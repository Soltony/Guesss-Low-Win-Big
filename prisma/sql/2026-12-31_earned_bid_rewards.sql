-- Rewards: the EarnedBidReward and EarnedBidRewardRecipient tables,
-- EarnedBidGrant.rewardId, and the SMS a rewarded customer receives. Purely
-- additive. Run it before deploying the build that uses it. The message is only
-- added if it is not there yet, so wording edited under Notifications is kept.
--
--   npx prisma db execute --file prisma/sql/2026-12-31_earned_bid_rewards.sql --schema prisma/schema.prisma

BEGIN TRY

BEGIN TRAN;

-- AlterTable
ALTER TABLE [dbo].[EarnedBidGrant] ADD [rewardId] NVARCHAR(1000);

-- CreateTable
CREATE TABLE [dbo].[EarnedBidReward] (
    [id] NVARCHAR(1000) NOT NULL,
    [reason] NVARCHAR(500) NOT NULL,
    [bidsPerCustomer] INT NOT NULL,
    [changeId] NVARCHAR(1000) NOT NULL,
    [messagesDue] BIT NOT NULL CONSTRAINT [EarnedBidReward_messagesDue_df] DEFAULT 0,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [EarnedBidReward_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [EarnedBidReward_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [EarnedBidReward_changeId_key] UNIQUE NONCLUSTERED ([changeId])
);

-- CreateTable
CREATE TABLE [dbo].[EarnedBidRewardRecipient] (
    [id] NVARCHAR(1000) NOT NULL,
    [rewardId] NVARCHAR(1000) NOT NULL,
    [phoneNumber] NVARCHAR(1000) NOT NULL,
    [fullName] NVARCHAR(1000),
    [notifiedAt] DATETIME2,
    CONSTRAINT [EarnedBidRewardRecipient_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [EarnedBidRewardRecipient_rewardId_phoneNumber_key] UNIQUE NONCLUSTERED ([rewardId],[phoneNumber])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [EarnedBidReward_createdAt_idx] ON [dbo].[EarnedBidReward]([createdAt]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [EarnedBidRewardRecipient_phoneNumber_idx] ON [dbo].[EarnedBidRewardRecipient]([phoneNumber]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [EarnedBidGrant_rewardId_idx] ON [dbo].[EarnedBidGrant]([rewardId]);

-- AddForeignKey
ALTER TABLE [dbo].[EarnedBidGrant] ADD CONSTRAINT [EarnedBidGrant_rewardId_fkey] FOREIGN KEY ([rewardId]) REFERENCES [dbo].[EarnedBidReward]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[EarnedBidReward] ADD CONSTRAINT [EarnedBidReward_changeId_fkey] FOREIGN KEY ([changeId]) REFERENCES [dbo].[PendingChange]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[EarnedBidRewardRecipient] ADD CONSTRAINT [EarnedBidRewardRecipient_rewardId_fkey] FOREIGN KEY ([rewardId]) REFERENCES [dbo].[EarnedBidReward]([id]) ON DELETE CASCADE ON UPDATE CASCADE;

-- The message template, which the seed script only gives to a new database.
IF NOT EXISTS (SELECT 1 FROM [dbo].[NotificationTemplate] WHERE [code] = N'EARNED_BIDS_REWARD')
INSERT INTO [dbo].[NotificationTemplate] ([id], [code], [name], [channel], [bodyEn], [bodyAm], [active], [createdAt], [updatedAt])
VALUES (
    CONVERT(NVARCHAR(36), NEWID()),
    N'EARNED_BIDS_REWARD',
    N'Free bids given as a reward',
    N'SMS',
    N'GuessLow: {bank} has rewarded you with {bids} free bid(s). You now have {balance} free bid(s) to play on earned auctions. {validity}',
    N'GuessLow: {bank} {bids} ነፃ ጨረታ ሸልሞዎታል። አሁን በነፃ ጨረታዎች ላይ የሚጠቀሙበት {balance} ነፃ ጨረታ አለዎት። {validity}',
    1,
    SYSUTCDATETIME(),
    SYSUTCDATETIME()
);

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
