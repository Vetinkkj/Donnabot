-- CreateEnum
CREATE TYPE "SavedContactSource" AS ENUM ('PHONE', 'MANUAL');

-- AlterTable
ALTER TABLE "stores" ADD COLUMN     "replyOnlySavedContacts" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "contactsSyncRequestedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "saved_contacts" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "phoneKey" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "name" TEXT,
    "source" "SavedContactSource" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "saved_contacts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "saved_contacts_storeId_idx" ON "saved_contacts"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "saved_contacts_storeId_phoneKey_key" ON "saved_contacts"("storeId", "phoneKey");

-- AddForeignKey
ALTER TABLE "saved_contacts" ADD CONSTRAINT "saved_contacts_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;
