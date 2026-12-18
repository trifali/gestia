-- AlterTable
ALTER TABLE "LeadInboundWebhook" ADD COLUMN     "metaLastError" TEXT,
ADD COLUMN     "metaLastSentAt" TIMESTAMP(3);
