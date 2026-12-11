CREATE TABLE `TenantShard` (
    `id` VARCHAR(191) NOT NULL,
    `shardNumber` INTEGER NOT NULL,
    `databaseName` VARCHAR(64) NOT NULL,
    `databaseUser` VARCHAR(32) NOT NULL,
    `encryptedConnection` TEXT NOT NULL,
    `capacity` INTEGER NOT NULL DEFAULT 5,
    `assignedWorkspaceCount` INTEGER NOT NULL DEFAULT 0,
    `status` VARCHAR(24) NOT NULL DEFAULT 'QUEUED',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `nextAttemptAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `lockedAt` DATETIME(3) NULL,
    `lastError` TEXT NULL,
    `schemaVersion` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `provisionedAt` DATETIME(3) NULL,
    UNIQUE INDEX `TenantShard_shardNumber_key`(`shardNumber`),
    UNIQUE INDEX `TenantShard_databaseName_key`(`databaseName`),
    UNIQUE INDEX `TenantShard_databaseUser_key`(`databaseUser`),
    INDEX `TenantShard_status_nextAttemptAt_idx`(`status`, `nextAttemptAt`),
    INDEX `TenantShard_status_assignedWorkspaceCount_idx`(`status`, `assignedWorkspaceCount`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `TenantShardAllocator` (
    `id` VARCHAR(64) NOT NULL,
    `nextShardNumber` INTEGER NOT NULL DEFAULT 1,
    `updatedAt` DATETIME(3) NOT NULL,
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `TenantShardAllocator` (`id`, `nextShardNumber`, `updatedAt`)
VALUES ('workspace-shard-allocation', 1, CURRENT_TIMESTAMP(3));

ALTER TABLE `TenantDatabase`
    MODIFY `databaseName` VARCHAR(64) NULL,
    MODIFY `databaseUser` VARCHAR(32) NULL,
    MODIFY `encryptedConnection` TEXT NULL,
    ADD COLUMN `tenantId` VARCHAR(64) NULL,
    ADD COLUMN `shardId` VARCHAR(191) NULL;

UPDATE `TenantDatabase`
SET `tenantId` = CONCAT('legacy_', SUBSTRING(SHA2(`id`, 256), 1, 57))
WHERE `tenantId` IS NULL;

ALTER TABLE `TenantDatabase`
    MODIFY `tenantId` VARCHAR(64) NOT NULL,
    ADD UNIQUE INDEX `TenantDatabase_tenantId_key`(`tenantId`),
    ADD INDEX `TenantDatabase_shardId_status_idx`(`shardId`, `status`),
    ADD CONSTRAINT `TenantDatabase_shardId_fkey`
        FOREIGN KEY (`shardId`) REFERENCES `TenantShard`(`id`)
        ON DELETE RESTRICT ON UPDATE CASCADE;
