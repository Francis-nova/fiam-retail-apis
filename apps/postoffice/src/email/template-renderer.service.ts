import { join } from 'path';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PostofficeConfig } from '../config/configuration';
import * as pug from 'pug';

// Sent inline with every email (see ZeptomailEmailProvider) so it can't break
// when the website moves files, as the old usefiam.com WordPress URL did.
export const LOGO_CID = 'fiam-logo';

export const TEMPLATES_DIR = join(
  process.cwd(),
  'dist/apps/postoffice/email/templates',
);

@Injectable()
export class TemplateRendererService {
  // nest-cli's asset-copy always places these at <outDir>/email/templates
  // (outDir is dist/apps/postoffice — see nest-cli.json) regardless of how
  // deeply the compiler nests the compiled .js beside it (this project's
  // tsconfig pulls in ../../libs, so its rootDir inference nests emitted
  // output under apps/postoffice/apps/postoffice/src/...). Resolving from
  // process.cwd() — always apis/, the same assumption this app's
  // ConfigModule envFilePath makes — sidesteps that entirely.
  private readonly templatesDir = TEMPLATES_DIR;

  constructor(
    private readonly configService: ConfigService<PostofficeConfig, true>,
  ) {}

  render(templateName: string, locals: Record<string, unknown>): string {
    return pug.renderFile(join(this.templatesDir, `${templateName}.pug`), {
      logoUrl: `cid:${LOGO_CID}`,
      year: new Date().getFullYear(),
      envLabel: this.configService.get('email', { infer: true }).envLabel,
      ...locals,
      // Compiled functions are cached by filename — the file is only read
      // and compiled once per process, not on every send.
      cache: true,
    });
  }
}
