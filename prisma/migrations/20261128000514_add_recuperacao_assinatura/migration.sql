/*
  Warnings:

  - A unique constraint covering the columns `[stripeCheckoutSessionId]` on the table `Assinatura` will be added. If there are existing duplicate values, this will fail.
  - A unique constraint covering the columns `[stripePaymentIntentId]` on the table `Assinatura` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterTable
ALTER TABLE "Assinatura" ADD COLUMN     "stripeCheckoutSessionId" TEXT,
ADD COLUMN     "stripePaymentIntentId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Assinatura_stripeCheckoutSessionId_key" ON "Assinatura"("stripeCheckoutSessionId");

-- CreateIndex
CREATE UNIQUE INDEX "Assinatura_stripePaymentIntentId_key" ON "Assinatura"("stripePaymentIntentId");
