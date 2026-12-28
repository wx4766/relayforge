import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsString,
  IsUUID,
  Length,
  Matches,
} from 'class-validator';
import { ValidateIf } from 'class-validator';
import {
  DEFECT_CASE_STATUSES,
  DEFECT_CLASSIFICATION_VERDICTS,
  DEFECT_SEVERITIES,
  type DefectCaseStatus,
  type DefectClassificationVerdict,
  type DefectSeverity,
} from '@relayforge/engineering-domain';
import { SkipIfUndefined } from '../../common/validation';

export class CreateDefectCaseDto {
  @IsString()
  @Length(1, 200)
  @Matches(/\S/, { message: 'title must not be blank' })
  title!: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 4000)
  @Matches(/\S/, { message: 'description must not be blank' })
  description?: string;

  @SkipIfUndefined()
  @IsIn(DEFECT_SEVERITIES)
  severity?: DefectSeverity;
}

export class ListDefectCasesQueryDto {
  @SkipIfUndefined()
  @IsIn(DEFECT_CASE_STATUSES)
  status?: DefectCaseStatus;

  @SkipIfUndefined()
  @IsIn(DEFECT_SEVERITIES)
  severity?: DefectSeverity;
}

export class UpdateDefectCaseDto {
  @SkipIfUndefined()
  @IsString()
  @Length(1, 200)
  @Matches(/\S/, { message: 'title must not be blank' })
  title?: string;

  /** `null` explicitly clears the description; omitted leaves it unchanged. */
  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @IsString()
  @Length(1, 4000)
  @Matches(/\S/, { message: 'description must not be blank' })
  description?: string | null;

  @SkipIfUndefined()
  @IsIn(DEFECT_SEVERITIES)
  severity?: DefectSeverity;
}

export class TransitionDefectCaseDto {
  @IsIn(DEFECT_CASE_STATUSES)
  status!: DefectCaseStatus;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 1000)
  note?: string;
}

export class AddDefectEvidenceDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsUUID('4', { each: true })
  artifactIds!: string[];

  @SkipIfUndefined()
  @IsString()
  @Length(1, 1000)
  note?: string;
}

export class ClassifyDefectCaseDto {
  @IsIn(DEFECT_CLASSIFICATION_VERDICTS)
  verdict!: DefectClassificationVerdict;

  @IsString()
  @Length(1, 4000)
  @Matches(/\S/, { message: 'rationale must not be blank' })
  rationale!: string;

  @SkipIfUndefined()
  @IsString()
  @Length(1, 4000)
  @Matches(/\S/, { message: 'rootCauseAnalysis must not be blank' })
  rootCauseAnalysis?: string;

  @SkipIfUndefined()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  evidenceArtifactIds?: string[];
}
