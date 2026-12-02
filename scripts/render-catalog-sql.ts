import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
export function checkHistoricalSql(): void {
  const manifest = JSON.parse(readFileSync(new URL('../prisma/historical-sql-sha256.json', import.meta.url), 'utf8')) as Record<string, string>;
  const files = ['000_roles.sql', '001_schema.sql', '002_constraints.sql', '003_rls.sql', '004_auth_context.sql',
    '005_password_recovery.sql', '006_companies.sql', '007_initial_invitations.sql', '008_recovery_steps.sql'];
  if (Object.keys(manifest).length !== files.length) throw new Error('Manifiesto histórico incompleto.');
  for (const file of files) {
    const hash = createHash('sha256').update(readFileSync(new URL(`../prisma/sql/${file}`, import.meta.url))).digest('hex');
    if (hash !== manifest[file]) throw new Error('SQL histórico alterado. No regenerar archivos publicados.');
  }
}

/** Narrow allowlist for this exact increment, NOT a general SQL parser. */
export function renderCatalogSchema(output: string): string {
  const ddl = output.replace(/--[^\r\n]*/g, '').trim();
  const statements = ddl.split(';').map(s => s.trim()).filter(Boolean);
  if (!statements.length || statements.some(s => !(
    /^CREATE TABLE "app_private"\."(?:category|product)" \(/.test(s) ||
    /^CREATE (?:UNIQUE )?INDEX "[a-z_]+" ON "app_private"\."(?:category|product)"\(/.test(s) ||
    /^ALTER TABLE "app_private"\."(?:category|product)" ADD CONSTRAINT "[a-z_]+" FOREIGN KEY \(/.test(s)
  )) || /\b(?:DROP|DELETE|TRUNCATE|GRANT|INSERT|UPDATE)\b(?!\s+RESTRICT)/.test(ddl.replace(/ON UPDATE RESTRICT/g, '')) ||
      (ddl.match(/CREATE TABLE /g) ?? []).length !== 2 ||
      !ddl.includes('CREATE TABLE "app_private"."category"') || !ddl.includes('CREATE TABLE "app_private"."product"')) {
    throw new Error('El diff contiene cambios fuera del incremento de catálogo.');
  }
  return `-- Catálogo RF-07: diff offline baseline.prisma -> schema.prisma. NO aplicar en DEV sin autorización.\n-- Complementar con 010_catalog_access.sql; nunca exponer el incremento incompleto.\nBEGIN;\nSET LOCAL ROLE wc_data_owner;\n\n${output.trim()}\n\nCOMMIT;\n`;
}
export function checkCatalogSchema(): void {
  checkHistoricalSql();
  const cli = fileURLToPath(new URL('../node_modules/prisma/build/index.js', import.meta.url));
  const output = execFileSync(process.execPath, [cli, 'migrate', 'diff', '--from-schema', 'prisma/baseline.prisma',
    '--to-schema', 'prisma/schema.prisma', '--script'],
  { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000, maxBuffer: 5 * 1024 * 1024 });
  const target = new URL('../prisma/sql/009_catalog_schema.sql', import.meta.url);
  const expected = renderCatalogSchema(output);
  if (!existsSync(target) || readFileSync(target, 'utf8') !== expected) throw new Error('SQL009 falta o difiere del diff incremental.');
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) throw new Error('No se admiten parámetros ni conexiones.');
    checkCatalogSchema();
    console.log('OK: SQL000–008 inmutables y diff incremental009 coincidente; sin conexión ni SQL ejecutado.');
  } catch {
    console.error('No coincide el historial/diff de catálogo. Revisar artefactos públicos; no se ejecutó SQL.');
    process.exitCode = 1;
  }
}
