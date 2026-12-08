import { IsNotEmpty, IsString, Matches, MaxLength } from 'class-validator';

export class CreateVideoDto {
  /** Video title shown to viewers. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title: string;

  /** Original file name (including extension) of the uploaded video. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  @Matches(/\.[A-Za-z0-9]{1,10}$/, {
    message: 'filename must include a valid extension',
  })
  filename: string;
}
