ALTER TABLE `Post`
    ADD COLUMN `campaignId` VARCHAR(191) NULL,
    ADD INDEX `Post_workspaceId_campaignId_scheduledAt_idx`(`workspaceId`, `campaignId`, `scheduledAt`),
    ADD CONSTRAINT `Post_campaignId_fkey`
        FOREIGN KEY (`campaignId`) REFERENCES `ContentPlan`(`id`)
        ON DELETE SET NULL ON UPDATE CASCADE;
