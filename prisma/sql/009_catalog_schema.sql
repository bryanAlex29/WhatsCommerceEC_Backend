-- Catálogo RF-07: diff offline baseline.prisma -> schema.prisma. NO aplicar en DEV sin autorización.
-- Complementar con 010_catalog_access.sql; nunca exponer el incremento incompleto.
BEGIN;
SET LOCAL ROLE wc_data_owner;

-- CreateTable
CREATE TABLE "app_private"."category" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_private"."product" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "category_id" UUID NOT NULL,
    "price" DECIMAL(12,2) NOT NULL,
    "description" VARCHAR(2000),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "category_company_id_created_at_id_idx" ON "app_private"."category"("company_id", "created_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "category_company_id_id_key" ON "app_private"."category"("company_id", "id");

-- CreateIndex
CREATE INDEX "product_company_id_created_at_id_idx" ON "app_private"."product"("company_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "product_company_id_is_active_created_at_id_idx" ON "app_private"."product"("company_id", "is_active", "created_at", "id");

-- CreateIndex
CREATE INDEX "product_company_id_category_id_is_active_created_at_id_idx" ON "app_private"."product"("company_id", "category_id", "is_active", "created_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "product_company_id_code_key" ON "app_private"."product"("company_id", "code");

-- AddForeignKey
ALTER TABLE "app_private"."category" ADD CONSTRAINT "category_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app_private"."company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "app_private"."product" ADD CONSTRAINT "product_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "app_private"."company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "app_private"."product" ADD CONSTRAINT "product_company_id_category_id_fkey" FOREIGN KEY ("company_id", "category_id") REFERENCES "app_private"."category"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

COMMIT;
