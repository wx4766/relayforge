import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsObject,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import {
  PATCH_BRANCH_PATTERN,
  PATCH_COMMIT_PATTERN,
  PATCH_PROPOSAL_STATUSES,
  PATCH_REPOSITORY_PATTERN,
  VERIFICATION_RESULT_STATUSES,
  type PatchProposalStatus,
  type VerificationResultStatus,
} from '@relayforge/engineering-domain';
import { SkipIfUndefined } from '../../common/validation';

export class CreatePatchProposalDto {
  @IsUUID('4')
  defectCaseId!: string;

  @IsUUID('4')
  patchArtifactId!: string;

  @IsString()
  @Length(3, 200)
  @Matches(PATCH_REPOSITORY_PATTERN, { message: 'repository must be owner/name' })
  repository!: string;

  @SkipIfUndefined()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(999999)
  pullRequestNumber?: number;

  @IsString()
  @Length(1, 200)
  @Matches(PATCH_BRANCH_PATTERN, { message: 'targetBranch contains unsupported characters' })
  targetBranch!: string;

  @IsString()
  @Length(7, 64)
  @Matches(PATCH_COMMIT_PATTERN, { message: 'baseCommit must be a lowercase hex commit SHA' })
  baseCommit!: string;

  @IsString()
  @Length(7, 64)
  @Matches(PATCH_COMMIT_PATTERN, { message: 'headSha must be a lowercase hex commit SHA' })
  headSha!: string;

  @IsString()
  @Length(1, 2000)
  @Matches(/\S/, { message: 'summary must not be blank' })
  summary!: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 2000)
  @Matches(/\S/, { message: 'riskNotes must not be blank' })
  riskNotes?: string;

  @SkipIfUndefined()
  @IsUUID('4')
  supersedesPatchId?: string;
}

export class ListPatchProposalsQueryDto {
  @SkipIfUndefined()
  @IsUUID('4')
  defectCaseId?: string;

  @SkipIfUndefined()
  @IsIn(PATCH_PROPOSAL_STATUSES)
  status?: PatchProposalStatus;
}

export class CreateVerificationDto {
  @SkipIfUndefined()
  @IsString()
  @Length(1, 1000)
  note?: string;
}

export class CompleteVerificationDto {
  @IsIn(VERIFICATION_RESULT_STATUSES)
  status!: VerificationResultStatus;

  @SkipIfUndefined()
  @IsUUID('4')
  reportArtifactId?: string;

  @IsString()
  @Length(1, 2000)
  @Matches(/\S/, { message: 'summary must not be blank' })
  summary!: string;

  @SkipIfUndefined()
  @IsObject()
  environment?: Record<string, unknown>;

  /**
   * Trusted-runner attestation (RF-013): signed statement binding the run,
   * patch head SHA, report digest and repository. Validated server-side
   * (closed schema + freshness + Ed25519 signature against trusted keys).
   */
  @SkipIfUndefined()
  @IsObject()
  attestation?: Record<string, unknown>;
}

export class CreateMergeAuthorizationDto {
  @SkipIfUndefined()
  @IsString()
  @Length(1, 2000)
  @Matches(/\S/, { message: 'reason must not be blank' })
  reason?: string;

  @SkipIfUndefined()
  @Type(() => Number)
  @IsInt()
  @Min(60)
  @Max(86400)
  expiresInSeconds?: number;
}
