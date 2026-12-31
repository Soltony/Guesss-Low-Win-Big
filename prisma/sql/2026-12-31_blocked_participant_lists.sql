-- Blocked participant lists: ParticipantList.eligibilityMode. Purely additive:
-- every existing list becomes an invited list, which is what it already was.
-- Run it before deploying the build that uses it.
--
--   npx prisma db execute --file prisma/sql/2026-12-31_blocked_participant_lists.sql --schema prisma/schema.prisma

BEGIN TRY

BEGIN TRAN;

-- AlterTable
ALTER TABLE [dbo].[ParticipantList] ADD [eligibilityMode] NVARCHAR(1000) NOT NULL CONSTRAINT [ParticipantList_eligibilityMode_df] DEFAULT 'RESTRICTED';

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
