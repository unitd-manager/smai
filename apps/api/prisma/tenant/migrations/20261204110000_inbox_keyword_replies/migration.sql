ALTER TABLE `InboxAutomationRule`
  ADD COLUMN `messageKeywords` JSON NULL,
  ADD COLUMN `commentReplyText` VARCHAR(500) NULL,
  ADD COLUMN `mediaId` VARCHAR(191) NULL;

UPDATE `InboxAutomationRule`
SET `commentReplyText` = 'Thanks! Check your DMs for the link.'
WHERE `commentReplyText` IS NULL
  AND JSON_LENGTH(`keywords`) > 0;
