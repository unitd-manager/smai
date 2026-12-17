CREATE TABLE `MediaObject` (
    `id` VARCHAR(64) NOT NULL,
    `workspaceId` VARCHAR(191) NOT NULL,
    `siteId` VARCHAR(64) NULL,
    `brandId` VARCHAR(191) NULL,
    `scopeKey` CHAR(64) NOT NULL,
    `sha256` CHAR(64) NOT NULL,
    `mimeType` VARCHAR(127) NOT NULL,
    `sizeBytes` BIGINT NOT NULL,
    `storageKey` VARCHAR(1024) NOT NULL,
    `status` VARCHAR(24) NOT NULL DEFAULT 'PENDING',
    `verifiedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `deletedAt` DATETIME(3) NULL,
    UNIQUE INDEX `MediaObject_scopeKey_id_key`(`scopeKey`, `id`),
    UNIQUE INDEX `MediaObject_scopeKey_sha256_key`(`scopeKey`, `sha256`),
    INDEX `MediaObject_scopeKey_status_idx`(`scopeKey`, `status`),
    INDEX `MediaObject_status_createdAt_idx`(`status`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `MediaObjectReference` (
    `id` VARCHAR(191) NOT NULL,
    `workspaceId` VARCHAR(191) NOT NULL,
    `siteId` VARCHAR(64) NULL,
    `brandId` VARCHAR(191) NULL,
    `scopeKey` CHAR(64) NOT NULL,
    `mediaObjectId` VARCHAR(64) NOT NULL,
    `referenceType` VARCHAR(32) NOT NULL,
    `referenceId` VARCHAR(191) NOT NULL,
    `referencePath` VARCHAR(191) NOT NULL,
    `referenceKey` CHAR(64) NOT NULL,
    `ownerKey` CHAR(64) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `MediaObjectReference_referenceKey_key`(`referenceKey`),
    INDEX `MediaObjectReference_ownerKey_idx`(`ownerKey`),
    INDEX `MediaObjectReference_scopeKey_mediaObjectId_idx`(`scopeKey`, `mediaObjectId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `MediaAsset`
  ADD COLUMN `mediaObjectId` VARCHAR(64) NULL,
  ADD COLUMN `mediaObjectScopeKey` CHAR(64) NULL;

CREATE INDEX `MediaAsset_mediaObjectScopeKey_mediaObjectId_idx`
  ON `MediaAsset`(`mediaObjectScopeKey`, `mediaObjectId`);

ALTER TABLE `MediaObject`
  ADD CONSTRAINT `MediaObject_workspaceId_fkey`
  FOREIGN KEY (`workspaceId`) REFERENCES `Workspace`(`id`)
  ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT `MediaObject_siteId_fkey`
  FOREIGN KEY (`siteId`) REFERENCES `Site`(`siteId`)
  ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT `MediaObject_brandId_fkey`
  FOREIGN KEY (`brandId`) REFERENCES `Brand`(`id`)
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE `MediaObjectReference`
  ADD CONSTRAINT `MediaObjectReference_workspaceId_fkey`
  FOREIGN KEY (`workspaceId`) REFERENCES `Workspace`(`id`)
  ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT `MediaObjectReference_siteId_fkey`
  FOREIGN KEY (`siteId`) REFERENCES `Site`(`siteId`)
  ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT `MediaObjectReference_brandId_fkey`
  FOREIGN KEY (`brandId`) REFERENCES `Brand`(`id`)
  ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT `MediaObjectReference_scopeKey_mediaObjectId_fkey`
  FOREIGN KEY (`scopeKey`, `mediaObjectId`)
  REFERENCES `MediaObject`(`scopeKey`, `id`)
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE `MediaAsset`
  ADD CONSTRAINT `MediaAsset_mediaObjectScopeKey_mediaObjectId_fkey`
  FOREIGN KEY (`mediaObjectScopeKey`, `mediaObjectId`)
  REFERENCES `MediaObject`(`scopeKey`, `id`)
  ON DELETE RESTRICT ON UPDATE CASCADE;
