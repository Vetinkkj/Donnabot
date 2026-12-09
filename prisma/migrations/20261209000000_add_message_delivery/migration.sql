-- AlterTable
ALTER TABLE "messages" ADD COLUMN     "whatsappMessageId" TEXT,
ADD COLUMN     "deliveryStatus" TEXT,
ADD COLUMN     "deliveryError" TEXT;

-- CreateIndex
CREATE INDEX "messages_whatsappMessageId_idx" ON "messages"("whatsappMessageId");
