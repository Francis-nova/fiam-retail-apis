import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { readFileSync } from 'fs';
import { join } from 'path';
import { ConfigService } from '@nestjs/config';
import { SendMailClient } from 'zeptomail';
import { PostofficeConfig } from '../config/configuration';
import { EmailMessage, EmailProvider } from './email-provider.interface';
import { LOGO_CID, TEMPLATES_DIR } from './template-renderer.service';

// ZeptoMail Node SDK — https://www.npmjs.com/package/zeptomail
// The SDK sends `token` through as the raw Authorization header value, so
// ZEPTOMAIL_TOKEN must be the full "Send Mail Token" string as copied from
// the dashboard (already prefixed "Zoho-enczapikey ..."), not just the key.
@Injectable()
export class ZeptomailEmailProvider implements EmailProvider {
  private readonly logger = new Logger(ZeptomailEmailProvider.name);

  private readonly logoBase64 = this.loadLogo();

  constructor(
    private readonly configService: ConfigService<PostofficeConfig, true>,
  ) {}

  // A missing logo shouldn't stop emails going out.
  private loadLogo(): string | undefined {
    try {
      return readFileSync(join(TEMPLATES_DIR, 'fiam-logo.png')).toString(
        'base64',
      );
    } catch (err) {
      this.logger.error(`Email logo not found: ${(err as Error).message}`);
      return undefined;
    }
  }

  async send(message: EmailMessage): Promise<void> {
    const { fromAddress, fromName, envLabel, zeptomail } =
      this.configService.get('email', { infer: true });

    if (!zeptomail.token) {
      throw new ServiceUnavailableException(
        'Email delivery is not configured (missing ZEPTOMAIL_TOKEN)',
      );
    }

    const client = new SendMailClient({
      url: zeptomail.baseUrl,
      token: zeptomail.token,
    });

    try {
      await client.sendMail({
        from: { address: fromAddress, name: fromName },
        to: [
          {
            email_address: {
              address: message.to,
              name: message.toName ?? message.to,
            },
          },
        ],
        subject: envLabel
          ? `[${envLabel}] ${message.subject}`
          : message.subject,
        htmlbody: message.html,
        ...(this.logoBase64 && {
          inline_images: [
            { mime_type: 'image/png', content: this.logoBase64, cid: LOGO_CID },
          ],
        }),
      });
    } catch (err) {
      this.logger.error(`ZeptoMail send failed: ${(err as Error).message}`);
      throw new ServiceUnavailableException('Failed to send email');
    }
  }
}
