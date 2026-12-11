CREATE TABLE `Site` (
    `siteId` VARCHAR(64) NOT NULL,
    `workspaceId` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `url` VARCHAR(2048) NULL,
    `normalizedHost` VARCHAR(255) NULL,
    `settings` JSON NULL,
    `isActive` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    UNIQUE INDEX `Site_workspaceId_siteId_key`(`workspaceId`, `siteId`),
    UNIQUE INDEX `Site_workspaceId_normalizedHost_key`(`workspaceId`, `normalizedHost`),
    INDEX `Site_workspaceId_isActive_createdAt_idx`(`workspaceId`, `isActive`, `createdAt`),
    PRIMARY KEY (`siteId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `CompanyProfile` ADD COLUMN `siteId` VARCHAR(64) NULL;
ALTER TABLE `MediaAsset` ADD COLUMN `siteId` VARCHAR(64) NULL;
ALTER TABLE `VideoRenderJob` ADD COLUMN `siteId` VARCHAR(64) NULL;
ALTER TABLE `Design` ADD COLUMN `siteId` VARCHAR(64) NULL;
ALTER TABLE `GeneratedContent` ADD COLUMN `siteId` VARCHAR(64) NULL;
ALTER TABLE `ContentVersion` ADD COLUMN `siteId` VARCHAR(64) NULL;
ALTER TABLE `ContentSet` ADD COLUMN `siteId` VARCHAR(64) NULL;
ALTER TABLE `ContentPlan` ADD COLUMN `siteId` VARCHAR(64) NULL;
ALTER TABLE `Post` ADD COLUMN `siteId` VARCHAR(64) NULL;
ALTER TABLE `PostTarget` ADD COLUMN `siteId` VARCHAR(64) NULL;

CREATE INDEX `CompanyProfile_workspaceId_siteId_idx` ON `CompanyProfile`(`workspaceId`, `siteId`);
CREATE INDEX `MediaAsset_workspaceId_siteId_createdAt_idx` ON `MediaAsset`(`workspaceId`, `siteId`, `createdAt`);
CREATE INDEX `VideoRenderJob_workspaceId_siteId_createdAt_idx` ON `VideoRenderJob`(`workspaceId`, `siteId`, `createdAt`);
CREATE INDEX `Design_workspaceId_siteId_createdAt_idx` ON `Design`(`workspaceId`, `siteId`, `createdAt`);
CREATE INDEX `GeneratedContent_workspaceId_siteId_createdAt_idx` ON `GeneratedContent`(`workspaceId`, `siteId`, `createdAt`);
CREATE INDEX `ContentVersion_workspaceId_siteId_createdAt_idx` ON `ContentVersion`(`workspaceId`, `siteId`, `createdAt`);
CREATE INDEX `ContentSet_workspaceId_siteId_createdAt_idx` ON `ContentSet`(`workspaceId`, `siteId`, `createdAt`);
CREATE INDEX `ContentPlan_workspaceId_siteId_startsAt_idx` ON `ContentPlan`(`workspaceId`, `siteId`, `startsAt`);
CREATE INDEX `Post_workspaceId_siteId_scheduledAt_idx` ON `Post`(`workspaceId`, `siteId`, `scheduledAt`);
CREATE INDEX `PostTarget_workspaceId_siteId_status_idx` ON `PostTarget`(`workspaceId`, `siteId`, `status`);

INSERT INTO `Site` (`siteId`, `workspaceId`, `name`, `url`, `createdAt`, `updatedAt`)
SELECT CONCAT('site_', LEFT(SHA2(CONCAT('smai-site:', profile.`id`), 256), 32)),
       profile.`workspaceId`, LEFT(profile.`companyWebsite`, 191),
       profile.`companyWebsite`, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)
FROM `CompanyProfile` AS profile
WHERE profile.`companyWebsite` IS NOT NULL AND TRIM(profile.`companyWebsite`) <> '';

UPDATE `CompanyProfile` AS profile
SET profile.`siteId` = CONCAT('site_', LEFT(SHA2(CONCAT('smai-site:', profile.`id`), 256), 32))
WHERE profile.`companyWebsite` IS NOT NULL AND TRIM(profile.`companyWebsite`) <> '';

ALTER TABLE `Site`
  ADD CONSTRAINT `Site_workspaceId_fkey`
  FOREIGN KEY (`workspaceId`) REFERENCES `Workspace`(`id`)
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE `CompanyProfile`
  ADD CONSTRAINT `CompanyProfile_workspaceId_siteId_fkey`
  FOREIGN KEY (`workspaceId`, `siteId`) REFERENCES `Site`(`workspaceId`, `siteId`)
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `MediaAsset`
  ADD CONSTRAINT `MediaAsset_workspaceId_siteId_fkey`
  FOREIGN KEY (`workspaceId`, `siteId`) REFERENCES `Site`(`workspaceId`, `siteId`)
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `VideoRenderJob`
  ADD CONSTRAINT `VideoRenderJob_workspaceId_siteId_fkey`
  FOREIGN KEY (`workspaceId`, `siteId`) REFERENCES `Site`(`workspaceId`, `siteId`)
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Design`
  ADD CONSTRAINT `Design_workspaceId_siteId_fkey`
  FOREIGN KEY (`workspaceId`, `siteId`) REFERENCES `Site`(`workspaceId`, `siteId`)
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `GeneratedContent`
  ADD CONSTRAINT `GeneratedContent_workspaceId_siteId_fkey`
  FOREIGN KEY (`workspaceId`, `siteId`) REFERENCES `Site`(`workspaceId`, `siteId`)
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ContentVersion`
  ADD CONSTRAINT `ContentVersion_workspaceId_siteId_fkey`
  FOREIGN KEY (`workspaceId`, `siteId`) REFERENCES `Site`(`workspaceId`, `siteId`)
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ContentSet`
  ADD CONSTRAINT `ContentSet_workspaceId_siteId_fkey`
  FOREIGN KEY (`workspaceId`, `siteId`) REFERENCES `Site`(`workspaceId`, `siteId`)
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ContentPlan`
  ADD CONSTRAINT `ContentPlan_workspaceId_siteId_fkey`
  FOREIGN KEY (`workspaceId`, `siteId`) REFERENCES `Site`(`workspaceId`, `siteId`)
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Post`
  ADD CONSTRAINT `Post_workspaceId_siteId_fkey`
  FOREIGN KEY (`workspaceId`, `siteId`) REFERENCES `Site`(`workspaceId`, `siteId`)
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PostTarget`
  ADD CONSTRAINT `PostTarget_workspaceId_siteId_fkey`
  FOREIGN KEY (`workspaceId`, `siteId`) REFERENCES `Site`(`workspaceId`, `siteId`)
  ON DELETE RESTRICT ON UPDATE CASCADE;
