import { AuthError } from '../auth/errors.js';
import { catalogIdentifier, catalogPrice, categoryInput, categoryQuery, productInput, productQuery } from './input.js';

const categoryId = '11111111-1111-4111-8111-111111111111';
const product = { name: 'Producto sintético', code: 'SKU-01', categoryId, price: '12.50' };
const validation = expect.objectContaining({ status: 400, code: 'VALIDATION_ERROR' });

describe('Catálogo: contrato de entrada sin HTTP ni persistencia', () => {
  it('normaliza textos sin NFC/case folding y deja descripción ausente como null', () => {
    expect(productInput({ ...product, name: '  Cafe\u0301  ', code: '  sku-01  ' }, false))
      .toEqual({ ...product, name: 'Cafe\u0301', code: 'sku-01', description: null });
    expect(productInput({ ...product, description: '  Descripción  ' }, false).description).toBe('Descripción');
    expect(productInput({ ...product, description: null }, false).description).toBeNull();
    expect(categoryInput({ name: '  Categoría sintética  ' })).toEqual({ name: 'Categoría sintética' });
  });
  it('PATCH omisión conserva; null solo puede quitar descripción', () => {
    expect(productInput({ name: 'Cambio' }, true)).toEqual({ name: 'Cambio' });
    expect(productInput({ description: null }, true)).toEqual({ description: null });
    expect(productInput({ price: '0.00' }, true)).toEqual({ price: '0.00' });
  });
  it.each(['name', 'code', 'categoryId', 'price'] as const)('alta requiere %s', field => {
    const input: Record<string, unknown> = { ...product }; delete input[field];
    expect(() => productInput(input, false)).toThrow(validation);
  });
  it.each([null, [], 'string', 12, new Date(), new Map(), {}, { name: undefined }, { name: null },
    { name: '' }, { name: '  ' }, { name: '\nNombre' }, { name: '\ud800' },
    { code: false }, { categoryId: null }, { categoryId: 'otro-id' }, { price: 12.50 },
    { description: '' }, { description: '  ' }, { description: 2 }, { description: '\u0000' },
  ])('rechaza PATCH inválido sin coerción %j', input => {
    expect(() => productInput(input, true)).toThrow(validation);
  });
  it.each(['id', 'companyId', 'userId', 'role', 'currency', 'isActive', 'stock', 'quantity', 'createdAt', 'updatedAt'])(
    'rechaza campo protegido %s', field => {
    expect(() => productInput({ [field]: 'no autorizado' }, true)).toThrow(expect.objectContaining({
      status: 400, fields: [{ field, code: 'PROTECTED_FIELD' }],
    }));
  });
  it.each(['unknown', '__proto__', 'constructor', '<script>caller-value</script>'])('no refleja clave desconocida %s', field => {
    const body = JSON.parse(`{"${field}":"PRIVATE_VALUE"}`) as unknown;
    try { productInput(body, true); throw new Error('Aceptó entrada inválida'); }
    catch (error) {
      expect(error).toBeInstanceOf(AuthError);
      expect(error).toMatchObject({ status: 400, fields: undefined });
      expect(JSON.stringify(error)).not.toContain('PRIVATE_VALUE');
      expect(JSON.stringify(error)).not.toContain(field);
    }
  });
  it('cuenta puntos de código, no unidades UTF16, y respeta límites inclusivos', () => {
    expect(productInput({ name: '😀'.repeat(150), code: '😀'.repeat(64), description: '😀'.repeat(2000) }, true))
      .toEqual({ name: '😀'.repeat(150), code: '😀'.repeat(64), description: '😀'.repeat(2000) });
    for (const [field, length] of [['name', 151], ['code', 65], ['description', 2001]] as const) {
      expect(() => productInput({ [field]: '😀'.repeat(length) }, true)).toThrow(expect.objectContaining({
        fields: [{ field, code: 'LENGTH' }],
      }));
    }
    expect(() => categoryInput({ name: 'a'.repeat(151) })).toThrow(validation);
  });
  it.each([{}, { name: null }, { name: ' ' }, { name: '\tA' }, { name: 'A', companyId: categoryId }, { name: 'A', price: '1.00' }])(
    'valida categoría de alta/edición %j', body => {
    expect(() => categoryInput(body)).toThrow(validation);
  });
  it('soporta objetos JSON sin prototipo sin aceptar herencia como campos', () => {
    const body: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    body.name = 'Seguro';
    expect(productInput(body, true)).toEqual({ name: 'Seguro' });
    expect(() => productInput(Object.create({ name: 'Heredado' }) as unknown, true)).toThrow(validation);
  });
});

describe('USD exacto: sin flotantes ni redondeo', () => {
  it.each(['0.00', '0.01', '0.10', '12.50', '9999999999.99'])('conserva representación canónica %s', price => {
    expect(catalogPrice(price)).toBe(price);
  });
  it.each([undefined, null, 0, 0.1, NaN, Infinity, true, {}, [], '', '0', '1.0', '1.000', '.50', '01.00',
    '-0.00', '-1.00', '+1.00', ' 1.00', '1.00 ', '1.00\n', '1,00', '1e2', '1e2.00', '１２.５０',
    '10000000000.00', '0.001', 'NaN', 'Infinity', '9'.repeat(10000),
  ])('rechaza representación inválida %j', price => {
    expect(() => catalogPrice(price)).toThrow(validation);
  });
  it('todos los centavos sintéticos de0.00 a9.99 conservan dos decimales', () => {
    for (let cents = 0; cents < 1000; cents++) {
      const text = `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
      expect(catalogPrice(text)).toBe(text);
    }
  });
});

describe('Consulta catálogo estricta: validación, no autorización', () => {
  it('aplica activos por defecto y normaliza filtros', () => {
    expect(productQuery('/api/companies/c/products')).toEqual({ status: 'active' });
    expect(productQuery(`/?q=%20SKU%20&categoryId=${categoryId}&status=all&cursor=opaque`))
      .toEqual({ status: 'all', q: 'SKU', categoryId, cursor: 'opaque' });
    expect(productQuery('/?status=inactive')).toEqual({ status: 'inactive' });
    expect(productQuery('/?q=%25_%27')).toEqual({ status: 'active', q: "%_'" }); // literal text, not a SQL expression
    expect(categoryQuery('/')).toBeUndefined();
    expect(categoryQuery('/?cursor=opaque')).toBe('opaque');
  });
  it.each(['/?limit=100', '/?offset=1', '/?companyId=x', '/?role=COMPANY_ADMIN', '/?q=', '/?q=%20',
    '/?q=a&q=b', '/?categoryId=', '/?categoryId=invalid', '/?status=', '/?status=ACTIVE',
    '/?cursor=a&cursor=b', '/?status=all&status=all', '/?q=%00', `/?q=${'a'.repeat(151)}`,
  ])('rechaza parámetros %s', url => {
    expect(() => productQuery(url)).toThrow(validation);
  });
  it.each(['/?cursor=', '/?cursor=%0A', '/?cursor=%C3%A1', `/?cursor=${'a'.repeat(2049)}`])('cursor malformado %s', url => {
    expect(() => productQuery(url)).toThrow(expect.objectContaining({ code: 'INVALID_CURSOR' }));
    expect(() => categoryQuery(url)).toThrow(expect.objectContaining({ code: 'INVALID_CURSOR' }));
  });
  it.each(['/?q=a', '/?status=active', '/?limit=20', '/?categoryId=x', '/?cursor=a&cursor=b'])('categorías solo admite cursor único %s', url => {
    expect(() => categoryQuery(url)).toThrow(validation);
  });
  it('UUIDs estrictos sin conversión silenciosa ni trim', () => {
    expect(catalogIdentifier(categoryId, 'categoryId')).toBe(categoryId);
    for (const value of [null, undefined, 12, 'bad', ` ${categoryId}`, `${categoryId}\n`]) {
      expect(() => catalogIdentifier(value, 'productId')).toThrow(validation);
    }
    expect(() => catalogIdentifier('aaaaaaaa-AAAA-4aaa-8aaa-aaaaaaaaaaaa', 'companyId')).toThrow(validation);
  });
});
