-- Earned auctions: Auction.auctionType, Bid.earnedGrantId, and the EarningRule,
-- EarningEvent and EarnedBidGrant tables. Purely additive: safe to run on a live
-- database, before or after deploying the build that uses it.
--
--   npx prisma db execute --file prisma/sql/2026-12-17_earned_auctions.sql --schema prisma/schema.prisma

BEGIN TRY

BEGIN TRAN;

-- AlterTable
ALTER TABLE [dbo].[Auction] ADD [auctionType] NVARCHAR(1000) NOT NULL CONSTRAINT [Auction_auctionType_df] DEFAULT 'PAID';

-- AlterTable
ALTER TABLE [dbo].[Bid] ADD [earnedGrantId] NVARCHAR(1000);

-- CreateTable
CREATE TABLE [dbo].[EarningRule] (
    [id] NVARCHAR(1000) NOT NULL,
    [source] NVARCHAR(1000) NOT NULL,
    [name] NVARCHAR(1000) NOT NULL,
    [minAmount] DECIMAL(18,2),
    [maxAmount] DECIMAL(18,2),
    [bidsAwarded] INT NOT NULL,
    [active] BIT NOT NULL CONSTRAINT [EarningRule_active_df] DEFAULT 1,
    [startsAt] DATETIME2,
    [endsAt] DATETIME2,
    [createdById] NVARCHAR(1000),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [EarningRule_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [EarningRule_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[EarningEvent] (
    [id] NVARCHAR(1000) NOT NULL,
    [source] NVARCHAR(1000) NOT NULL,
    [partner] NVARCHAR(1000) NOT NULL,
    [externalRef] NVARCHAR(128) NOT NULL,
    [dedupeKey] NVARCHAR(160) NOT NULL,
    [phoneNumber] NVARCHAR(1000) NOT NULL,
    [refereePhone] NVARCHAR(1000),
    [accountMasked] NVARCHAR(1000),
    [amount] DECIMAL(18,2),
    [currency] NVARCHAR(1000),
    [sourceBank] NVARCHAR(1000),
    [occurredAt] DATETIME2,
    [status] NVARCHAR(1000) NOT NULL,
    [reasonCode] NVARCHAR(1000),
    [reason] NVARCHAR(500),
    [bidsGranted] INT NOT NULL CONSTRAINT [EarningEvent_bidsGranted_df] DEFAULT 0,
    [ruleId] NVARCHAR(1000),
    [ruleSnapshot] NVARCHAR(max),
    [reversedAt] DATETIME2,
    [reversalRef] NVARCHAR(128),
    [bidsRevoked] INT NOT NULL CONSTRAINT [EarningEvent_bidsRevoked_df] DEFAULT 0,
    [payload] NVARCHAR(max),
    [ipAddress] NVARCHAR(1000),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [EarningEvent_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [EarningEvent_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [EarningEvent_dedupeKey_key] UNIQUE NONCLUSTERED ([dedupeKey])
);

-- CreateTable
CREATE TABLE [dbo].[EarnedBidGrant] (
    [id] NVARCHAR(1000) NOT NULL,
    [phoneNumber] NVARCHAR(1000) NOT NULL,
    [source] NVARCHAR(1000) NOT NULL,
    [status] NVARCHAR(1000) NOT NULL CONSTRAINT [EarnedBidGrant_status_df] DEFAULT 'ACTIVE',
    [granted] INT NOT NULL,
    [consumed] INT NOT NULL CONSTRAINT [EarnedBidGrant_consumed_df] DEFAULT 0,
    [remaining] INT NOT NULL,
    [revoked] INT NOT NULL CONSTRAINT [EarnedBidGrant_revoked_df] DEFAULT 0,
    [expiresAt] DATETIME2,
    [eventId] NVARCHAR(1000),
    [ruleId] NVARCHAR(1000),
    [note] NVARCHAR(500),
    [createdById] NVARCHAR(1000),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [EarnedBidGrant_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [EarnedBidGrant_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [EarningRule_source_active_idx] ON [dbo].[EarningRule]([source], [active]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [EarningRule_createdById_idx] ON [dbo].[EarningRule]([createdById]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [EarningEvent_phoneNumber_createdAt_idx] ON [dbo].[EarningEvent]([phoneNumber], [createdAt]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [EarningEvent_source_status_idx] ON [dbo].[EarningEvent]([source], [status]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [EarningEvent_externalRef_idx] ON [dbo].[EarningEvent]([externalRef]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [EarningEvent_refereePhone_idx] ON [dbo].[EarningEvent]([refereePhone]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [EarningEvent_createdAt_idx] ON [dbo].[EarningEvent]([createdAt]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [EarningEvent_ruleId_idx] ON [dbo].[EarningEvent]([ruleId]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [EarnedBidGrant_phoneNumber_status_idx] ON [dbo].[EarnedBidGrant]([phoneNumber], [status]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [EarnedBidGrant_eventId_idx] ON [dbo].[EarnedBidGrant]([eventId]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [EarnedBidGrant_ruleId_idx] ON [dbo].[EarnedBidGrant]([ruleId]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [EarnedBidGrant_createdById_idx] ON [dbo].[EarnedBidGrant]([createdById]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [EarnedBidGrant_expiresAt_idx] ON [dbo].[EarnedBidGrant]([expiresAt]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [Bid_earnedGrantId_idx] ON [dbo].[Bid]([earnedGrantId]);

-- AddForeignKey
ALTER TABLE [dbo].[Bid] ADD CONSTRAINT [Bid_earnedGrantId_fkey] FOREIGN KEY ([earnedGrantId]) REFERENCES [dbo].[EarnedBidGrant]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[EarningRule] ADD CONSTRAINT [EarningRule_createdById_fkey] FOREIGN KEY ([createdById]) REFERENCES [dbo].[User]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[EarningEvent] ADD CONSTRAINT [EarningEvent_ruleId_fkey] FOREIGN KEY ([ruleId]) REFERENCES [dbo].[EarningRule]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[EarnedBidGrant] ADD CONSTRAINT [EarnedBidGrant_eventId_fkey] FOREIGN KEY ([eventId]) REFERENCES [dbo].[EarningEvent]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[EarnedBidGrant] ADD CONSTRAINT [EarnedBidGrant_ruleId_fkey] FOREIGN KEY ([ruleId]) REFERENCES [dbo].[EarningRule]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[EarnedBidGrant] ADD CONSTRAINT [EarnedBidGrant_createdById_fkey] FOREIGN KEY ([createdById]) REFERENCES [dbo].[User]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH

