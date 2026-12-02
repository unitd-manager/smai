CREATE TABLE `BrandStrategy` (
    `id` VARCHAR(191) NOT NULL,
    `workspaceId` VARCHAR(191) NOT NULL,
    `brandId` VARCHAR(191) NOT NULL,
    `currentVersion` INTEGER NOT NULL DEFAULT 0,
    `status` VARCHAR(32) NOT NULL DEFAULT 'DRAFT',
    `cadencePerWeek` INTEGER NOT NULL DEFAULT 3,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    UNIQUE INDEX `BrandStrategy_brandId_key`(`brandId`),
    INDEX `BrandStrategy_workspaceId_status_idx`(`workspaceId`, `status`),
    PRIMARY KEY (`id`),
    CONSTRAINT `BrandStrategy_workspaceId_fkey` FOREIGN KEY (`workspaceId`) REFERENCES `Workspace`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `BrandStrategy_brandId_fkey` FOREIGN KEY (`brandId`) REFERENCES `Brand`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `BrandStrategyVersion` (
    `id` VARCHAR(191) NOT NULL,
    `workspaceId` VARCHAR(191) NOT NULL,
    `brandId` VARCHAR(191) NOT NULL,
    `strategyId` VARCHAR(191) NOT NULL,
    `version` INTEGER NOT NULL,
    `inputFingerprint` VARCHAR(64) NOT NULL,
    `inputSnapshot` JSON NOT NULL,
    `strategyJson` JSON NOT NULL,
    `validationJson` JSON NOT NULL,
    `provider` VARCHAR(32) NOT NULL,
    `model` VARCHAR(191) NULL,
    `status` VARCHAR(32) NOT NULL DEFAULT 'DRAFT',
    `createdById` VARCHAR(191) NULL,
    `approvedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE INDEX `BrandStrategyVersion_strategyId_version_key`(`strategyId`, `version`),
    INDEX `BrandStrategyVersion_workspaceId_brandId_createdAt_idx`(`workspaceId`, `brandId`, `createdAt`),
    INDEX `BrandStrategyVersion_brandId_inputFingerprint_idx`(`brandId`, `inputFingerprint`),
    PRIMARY KEY (`id`),
    CONSTRAINT `BrandStrategyVersion_workspaceId_fkey` FOREIGN KEY (`workspaceId`) REFERENCES `Workspace`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `BrandStrategyVersion_brandId_fkey` FOREIGN KEY (`brandId`) REFERENCES `Brand`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `BrandStrategyVersion_strategyId_fkey` FOREIGN KEY (`strategyId`) REFERENCES `BrandStrategy`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `BrandStrategyJob` (
    `id` VARCHAR(191) NOT NULL,
    `workspaceId` VARCHAR(191) NOT NULL,
    `brandId` VARCHAR(191) NOT NULL,
    `dedupeKey` VARCHAR(191) NOT NULL,
    `status` VARCHAR(32) NOT NULL DEFAULT 'QUEUED',
    `stage` VARCHAR(80) NOT NULL DEFAULT 'Queued',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `error` TEXT NULL,
    `startedAt` DATETIME(3) NULL,
    `completedAt` DATETIME(3) NULL,
    `runAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    UNIQUE INDEX `BrandStrategyJob_dedupe_unique`(`workspaceId`, `brandId`, `dedupeKey`),
    INDEX `BrandStrategyJob_queue_idx`(`status`, `runAt`, `createdAt`),
    INDEX `BrandStrategyJob_brand_idx`(`workspaceId`, `brandId`, `createdAt`),
    PRIMARY KEY (`id`),
    CONSTRAINT `BrandStrategyJob_workspaceId_fkey` FOREIGN KEY (`workspaceId`) REFERENCES `Workspace`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `BrandStrategyJob_brandId_fkey` FOREIGN KEY (`brandId`) REFERENCES `Brand`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `StrategyValidationRun` (
    `id` VARCHAR(191) NOT NULL,
    `workspaceId` VARCHAR(191) NOT NULL,
    `brandId` VARCHAR(191) NOT NULL,
    `strategyVersionId` VARCHAR(191) NOT NULL,
    `stage` VARCHAR(40) NOT NULL,
    `status` VARCHAR(32) NOT NULL,
    `reportJson` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX `StrategyValidationRun_workspaceId_brandId_createdAt_idx`(`workspaceId`, `brandId`, `createdAt`),
    INDEX `StrategyValidationRun_strategyVersionId_createdAt_idx`(`strategyVersionId`, `createdAt`),
    PRIMARY KEY (`id`),
    CONSTRAINT `StrategyValidationRun_workspaceId_fkey` FOREIGN KEY (`workspaceId`) REFERENCES `Workspace`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `StrategyValidationRun_brandId_fkey` FOREIGN KEY (`brandId`) REFERENCES `Brand`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `StrategyValidationRun_strategyVersionId_fkey` FOREIGN KEY (`strategyVersionId`) REFERENCES `BrandStrategyVersion`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `CompanyProfile`
    ADD COLUMN `subIndustry` TEXT NULL,
    ADD COLUMN `businessModel` TEXT NULL;
