-- CreateTable
CREATE TABLE `InboxAutomationConfig` (
    `id` VARCHAR(191) NOT NULL,
    `workspaceId` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT false,
    `aiRepliesEnabled` BOOLEAN NOT NULL DEFAULT false,
    `autoOptimizeEnabled` BOOLEAN NOT NULL DEFAULT false,
    `subscriptionStatus` VARCHAR(32) NOT NULL DEFAULT 'NOT_SUBSCRIBED',
    `subscriptionError` TEXT NULL,
    `lastWebhookAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `InboxAutomationConfig_accountId_key`(`accountId`),
    INDEX `InboxAutomationConfig_workspaceId_enabled_idx`(`workspaceId`, `enabled`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `InboxAutomationRule` (
    `id` VARCHAR(191) NOT NULL,
    `workspaceId` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `keywords` JSON NOT NULL,
    `responseText` TEXT NOT NULL,
    `linkUrl` VARCHAR(2048) NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `InboxAutomationRule_workspaceId_accountId_enabled_idx`(`workspaceId`, `accountId`, `enabled`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `InboxAutomationEvent` (
    `id` VARCHAR(191) NOT NULL,
    `workspaceId` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `provider` VARCHAR(32) NOT NULL,
    `eventType` VARCHAR(32) NOT NULL,
    `externalEventId` VARCHAR(191) NOT NULL,
    `senderKey` VARCHAR(64) NULL,
    `payload` JSON NULL,
    `status` VARCHAR(32) NOT NULL DEFAULT 'QUEUED',
    `lockedAt` DATETIME(3) NULL,
    `outcome` VARCHAR(32) NULL,
    `error` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `processedAt` DATETIME(3) NULL,

    UNIQUE INDEX `InboxAutomationEvent_accountId_externalEventId_key`(`accountId`, `externalEventId`),
    INDEX `InboxAutomationEvent_status_createdAt_idx`(`status`, `createdAt`),
    INDEX `InboxAutomationEvent_workspaceId_accountId_createdAt_idx`(`workspaceId`, `accountId`, `createdAt`),
    INDEX `InboxAutomationEvent_accountId_senderKey_createdAt_idx`(`accountId`, `senderKey`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `InboxAutomationConfig` ADD CONSTRAINT `InboxAutomationConfig_workspaceId_fkey` FOREIGN KEY (`workspaceId`) REFERENCES `Workspace`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `InboxAutomationConfig` ADD CONSTRAINT `InboxAutomationConfig_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `SocialAccount`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `InboxAutomationRule` ADD CONSTRAINT `InboxAutomationRule_workspaceId_fkey` FOREIGN KEY (`workspaceId`) REFERENCES `Workspace`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `InboxAutomationRule` ADD CONSTRAINT `InboxAutomationRule_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `SocialAccount`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `InboxAutomationEvent` ADD CONSTRAINT `InboxAutomationEvent_workspaceId_fkey` FOREIGN KEY (`workspaceId`) REFERENCES `Workspace`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `InboxAutomationEvent` ADD CONSTRAINT `InboxAutomationEvent_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `SocialAccount`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
