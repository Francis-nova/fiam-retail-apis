import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { CurrencyCode, sha256, type VerifiedId } from '@app/common';
import type { AuthConfig } from '../config/configuration';
import { SignupIdType, UsersService } from '../users/users.service';
import { User, UserStatus } from '../users/entities/user.entity';
import { PasswordService } from '../credentials/password.service';
import { OtpService } from '../otp/otp.service';
import { OtpPurpose } from '../otp/entities/otp.entity';
import { SessionsService } from '../sessions/sessions.service';
import { TokensService, TokenPair } from '../tokens/tokens.service';
import { DevicesService } from '../devices/devices.service';
import { BVN_PROVIDER } from '../kyc/bvn-provider.interface';
import type { BvnProvider } from '../kyc/bvn-provider.interface';
import { SIGNUP_NIN_PROVIDER } from '../kyc/nin-provider.interface';
import type { NinProvider } from '../kyc/nin-provider.interface';
import { normalizeDobToIso } from '../kyc/dob.util';
import { normalizeNigerianPhone } from '../phone/phone.util';
import { RegisterDto } from './dto/register.dto';
import { PendingLogin } from './entities/pending-login.entity';
import { generateRefreshToken } from '../tokens/token.util';
import { PaymentProvisioningPublisher } from '../messaging/payment-provisioning.publisher';
import { NotificationPublisher } from '../messaging/notification.publisher';
import { SlackNotifier } from '../messaging/slack-notifier.service';
import { SecurityAlertsService } from '../messaging/security-alerts.service';

export interface RequestMeta {
  deviceId?: string;
  deviceName?: string;
  userAgent?: string;
  ipAddress?: string;
}

export interface OnboardingProgress {
  emailVerified: boolean;
  phoneVerified: boolean;
  // Identity verified with either ID. The name stays because installed apps
  // use it to decide whether sign-up is finished.
  bvnVerified: boolean;
  pinSet: boolean;
  onboardingComplete: boolean;
}

export type LoginResult =
  | { pinRequired: true; loginTicket: string }
  | (TokenPair & { pinRequired: false; progress: OnboardingProgress });

// How long a PIN-confirmation ticket from an unrecognized-device login stays
// valid before the client has to sign in again.
const LOGIN_TICKET_TTL_MS = 5 * 60 * 1000;
const LOGIN_TICKET_MAX_ATTEMPTS = 5;

function isIdentityVerified(user: User): boolean {
  return !!(user.bvnVerifiedAt || user.signupNinVerifiedAt);
}

// The ID to open the customer's bank account with: only ever a verified one.
function verifiedIdOf(user: User): VerifiedId | null {
  if (user.bvnVerifiedAt && user.bvn) return { bvn: user.bvn };
  if (user.signupNinVerifiedAt && user.nin) return { nin: user.nin };
  return null;
}

function progressOf(user: User): OnboardingProgress {
  const emailVerified = !!user.emailVerifiedAt;
  const phoneVerified = !!user.phoneVerifiedAt;
  const bvnVerified = isIdentityVerified(user);
  const pinSet = !!user.transactionPinHash;
  return {
    emailVerified,
    phoneVerified,
    bvnVerified,
    pinSet,
    onboardingComplete: emailVerified && phoneVerified && bvnVerified,
  };
}

// Local-dev convenience only: lets the mobile app show the code on screen
// when no mailer/SMS is wired up. Never honoured in production, whatever the
// flag says — a code in an API response would defeat the verification.
function devOtp(otp: string): { otp?: string } {
  const enabled =
    process.env.EXPOSE_DEV_OTP === 'true' &&
    process.env.NODE_ENV !== 'production';
  return enabled ? { otp } : {};
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly passwordService: PasswordService,
    private readonly otpService: OtpService,
    private readonly sessionsService: SessionsService,
    private readonly tokensService: TokensService,
    private readonly devicesService: DevicesService,
    @InjectRepository(PendingLogin)
    private readonly pendingLoginsRepo: Repository<PendingLogin>,
    @Inject(BVN_PROVIDER) private readonly bvnProvider: BvnProvider,
    @Inject(SIGNUP_NIN_PROVIDER) private readonly ninProvider: NinProvider,
    private readonly config: ConfigService<AuthConfig, true>,
    private readonly paymentProvisioningPublisher: PaymentProvisioningPublisher,
    private readonly notificationPublisher: NotificationPublisher,
    private readonly slack: SlackNotifier,
    private readonly securityAlerts: SecurityAlertsService,
  ) {}

  private sendEmailOtp(
    user: { email: string; firstName: string },
    otp: string,
    intro: string,
    heading: string,
  ): void {
    this.notificationPublisher.requestEmail(user.email, 'verification-code', {
      heading,
      firstName: user.firstName,
      intro,
      code: otp,
      expiryMinutes: '5',
    });
  }

  async register(
    dto: RegisterDto,
  ): Promise<{ userId: string; email: string; otp?: string }> {
    let user = await this.usersService.findByEmail(dto.email);
    if (user && user.status === UserStatus.ACTIVE) {
      throw new ConflictException('An account with this email already exists');
    }
    // A suspended account must not be able to "resume signup" — that would
    // overwrite the password and, via the email OTP, flip it back to ACTIVE.
    if (user && user.status === UserStatus.SUSPENDED) {
      throw new ConflictException('An account with this email already exists');
    }

    const passwordHash = await this.passwordService.hash(dto.password);
    if (user) {
      // Unverified account resuming an earlier attempt — refresh their
      // details rather than blocking on the still-pending email OTP.
      await this.usersService.updateRegistrationDetails(user.id, {
        firstName: dto.firstName,
        lastName: dto.lastName,
        passwordHash,
      });
    } else {
      user = await this.usersService.create({
        email: dto.email,
        passwordHash,
        firstName: dto.firstName,
        lastName: dto.lastName,
      });
    }

    const otp = await this.otpService.generate(
      user.id,
      OtpPurpose.REGISTRATION,
    );
    this.sendEmailOtp(
      user,
      otp,
      'Use this code to verify your email and finish creating your Fiam account.',
      'Verify your email',
    );
    return { userId: user.id, email: user.email, ...devOtp(otp) };
  }

  async resendRegistrationOtp(email: string): Promise<{ otp?: string }> {
    const user = await this.usersService.findByEmail(email);
    if (
      !user ||
      user.emailVerifiedAt ||
      user.status !== UserStatus.PENDING_VERIFICATION
    ) {
      throw new BadRequestException('No pending registration for this email');
    }
    const otp = await this.otpService.generate(
      user.id,
      OtpPurpose.REGISTRATION,
    );
    this.sendEmailOtp(
      user,
      otp,
      'Use this code to verify your email and finish creating your Fiam account.',
      'Verify your email',
    );
    return { ...devOtp(otp) };
  }

  async verifyOtp(
    email: string,
    code: string,
    purpose: OtpPurpose,
    meta: RequestMeta,
  ): Promise<TokenPair & { progress: OnboardingProgress }> {
    const user = await this.usersService.findByEmail(email);
    if (!user) {
      throw new UnauthorizedException('Invalid or expired code');
    }

    const isValid = await this.otpService.verify(user.id, purpose, code);
    if (!isValid) {
      throw new UnauthorizedException('Invalid or expired code');
    }

    if (purpose === OtpPurpose.REGISTRATION) {
      // Only a genuinely pending signup may be activated by this OTP.
      if (user.status !== UserStatus.PENDING_VERIFICATION) {
        throw new UnauthorizedException('Invalid or expired code');
      }
      await this.usersService.markEmailVerified(user.id);
      this.slack.signedUp(user);
    }

    // One active session per customer — a second device resuming the same
    // pending registration (or any other prior session) must not stay live
    // once this one takes over. createExclusive revokes-and-creates
    // atomically (see its doc comment) so this holds even under concurrent
    // requests, not just sequential ones.
    await this.tokensService.revokeAllRefreshTokensForUser(user.id);

    const refreshed = await this.usersService.findById(user.id);
    const session = await this.sessionsService.createExclusive({
      userId: user.id,
      ...meta,
    });
    // Completing an OTP step is itself a strong proof of ownership — the
    // device that finished registration doesn't need a PIN challenge on its
    // very next login (it won't have a PIN yet anyway at this point).
    if (meta.deviceId) {
      await this.trustDevice(user, meta.deviceId, meta.deviceName);
    }
    const tokens = await this.tokensService.issueTokenPair(user.id, session.id);
    return { ...tokens, progress: progressOf(refreshed) };
  }

  // Trusts a device, and starts the CBN new-device outflow limit when this is
  // an existing customer activating on a device we haven't seen: either they
  // already had another device (a change), or the account predates the window
  // (so a first-ever device on an established account isn't a free pass).
  // A brand-new account's very first device is not limited by this rule.
  private async trustDevice(
    user: { id: string; createdAt: Date },
    deviceId: string,
    deviceName?: string | null,
  ): Promise<void> {
    const { created, hadOtherDevices } = await this.devicesService.trust(
      user.id,
      deviceId,
      deviceName,
    );
    if (!created) return;
    const accountAgeMs = Date.now() - user.createdAt.getTime();
    const established =
      accountAgeMs > this.usersService.deviceLimitHours * 3_600_000;
    if (hadOtherDevices || established) {
      await this.usersService.startDeviceLimit(user.id);
    }
  }

  async login(
    email: string,
    password: string,
    meta: RequestMeta,
  ): Promise<LoginResult> {
    const user = await this.usersService.findByEmail(email);
    if (!user || user.status !== UserStatus.ACTIVE) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const passwordMatches = await this.usersService.guardedVerify(
      user.id,
      'password',
      () => this.passwordService.verify(user.passwordHash, password),
      () => this.securityAlerts.lockout(user, 'password', meta.ipAddress),
    );
    if (!passwordMatches) {
      throw new UnauthorizedException('Invalid credentials');
    }

    // No PIN set yet is only possible mid-onboarding (before the mandatory
    // post-signup PIN prompt) — nothing to challenge against, so let the
    // wizard resume normally rather than demanding a PIN that can't exist.
    const deviceRecognized = !user.transactionPinHash
      ? true
      : await this.devicesService.isTrusted(user.id, meta.deviceId);

    if (deviceRecognized) {
      if (meta.deviceId) {
        await this.trustDevice(user, meta.deviceId, meta.deviceName);
      }
      // One active session per customer — logging in here must invalidate
      // whatever was still active elsewhere immediately, not just on that
      // other session's next natural expiry. createExclusive makes the
      // revoke-then-create atomic per user, closing the race where two
      // concurrent logins could otherwise both end up active.
      await this.tokensService.revokeAllRefreshTokensForUser(user.id);

      const session = await this.sessionsService.createExclusive({
        userId: user.id,
        ...meta,
      });
      const tokens = await this.tokensService.issueTokenPair(
        user.id,
        session.id,
      );
      return { ...tokens, pinRequired: false, progress: progressOf(user) };
    }

    // The right password from a device we haven't seen: the PIN challenge
    // below still blocks them, but the owner should hear about it.
    this.securityAlerts.newDevice(user, meta);

    const loginTicket = generateRefreshToken();
    await this.pendingLoginsRepo.save(
      this.pendingLoginsRepo.create({
        userId: user.id,
        ticketHash: sha256(loginTicket),
        deviceId: meta.deviceId ?? null,
        userAgent: meta.userAgent ?? null,
        ipAddress: meta.ipAddress ?? null,
        expiresAt: new Date(Date.now() + LOGIN_TICKET_TTL_MS),
      }),
    );
    return { pinRequired: true, loginTicket };
  }

  async confirmLoginPin(
    loginTicket: string,
    pin: string,
    meta: RequestMeta,
  ): Promise<TokenPair & { progress: OnboardingProgress }> {
    const pending = await this.pendingLoginsRepo.findOne({
      where: { ticketHash: sha256(loginTicket) },
    });
    if (
      !pending ||
      pending.consumedAt ||
      pending.expiresAt.getTime() < Date.now()
    ) {
      throw new UnauthorizedException(
        'Login session expired — please sign in again',
      );
    }
    if (pending.attempts >= LOGIN_TICKET_MAX_ATTEMPTS) {
      throw new UnauthorizedException(
        'Too many attempts — please sign in again',
      );
    }

    const user = await this.usersService.findById(pending.userId);
    if (!user.transactionPinHash) {
      throw new UnauthorizedException('Transaction PIN not set');
    }

    const pinHash = user.transactionPinHash;
    const pinMatches = await this.usersService.guardedVerify(
      user.id,
      'pin',
      () => this.passwordService.verify(pinHash, pin),
      () => this.securityAlerts.lockout(user, 'pin', meta.ipAddress),
    );
    if (!pinMatches) {
      await this.pendingLoginsRepo.update(pending.id, {
        attempts: pending.attempts + 1,
      });
      throw new UnauthorizedException('Incorrect PIN');
    }

    await this.pendingLoginsRepo.update(pending.id, {
      consumedAt: new Date(),
    });

    const deviceId = pending.deviceId ?? meta.deviceId;
    if (deviceId) {
      await this.trustDevice(user, deviceId, meta.deviceName);
    }

    // One active session per customer — this confirm is the moment the new
    // device fully takes over, so whatever was active elsewhere ends now.
    // createExclusive makes the revoke-then-create atomic per user.
    await this.tokensService.revokeAllRefreshTokensForUser(user.id);

    const session = await this.sessionsService.createExclusive({
      userId: user.id,
      deviceId: deviceId ?? undefined,
      deviceName: meta.deviceName,
      userAgent: pending.userAgent ?? meta.userAgent,
      ipAddress: pending.ipAddress ?? meta.ipAddress,
    });
    const tokens = await this.tokensService.issueTokenPair(user.id, session.id);
    return { ...tokens, progress: progressOf(user) };
  }

  async setTransactionPin(
    userId: string,
    pin: string,
    confirmPin: string,
  ): Promise<void> {
    const user = await this.usersService.findById(userId);
    if (user.transactionPinHash) {
      // Initial creation only — an existing PIN must go through
      // resetTransactionPin, which proves knowledge of the current one
      // first rather than letting anyone with a live session overwrite it.
      throw new ConflictException(
        'Transaction PIN already set — use reset instead',
      );
    }
    if (pin !== confirmPin) {
      throw new BadRequestException("PINs don't match");
    }
    const pinHash = await this.passwordService.hash(pin);
    await this.usersService.setTransactionPin(userId, pinHash);
    const updated = await this.usersService.findById(userId);
    await this.maybeRequestPaymentProvisioning(updated);
  }

  async transferCaps(userId: string) {
    return this.usersService.transferCapsFor(
      await this.usersService.findById(userId),
    );
  }

  // Changing a limit is PIN-gated: a stolen session must not be able to
  // raise the cap before draining the wallet.
  async setTransferCaps(
    userId: string,
    pin: string,
    perTransfer: number | null,
    daily: number | null,
  ) {
    await this.verifyTransactionPin(userId, pin);
    return this.usersService.setTransferCaps(userId, perTransfer, daily);
  }

  async transferLimit(userId: string) {
    return this.usersService.transferLimitFor(
      await this.usersService.findById(userId),
    );
  }

  async verifyTransactionPin(userId: string, pin: string): Promise<void> {
    const user = await this.usersService.findById(userId);
    if (!user.transactionPinHash) {
      throw new BadRequestException('No transaction PIN set');
    }
    const pinHash = user.transactionPinHash;
    const matches = await this.usersService.guardedVerify(
      userId,
      'pin',
      () => this.passwordService.verify(pinHash, pin),
      () => this.securityAlerts.lockout(user, 'pin'),
    );
    if (!matches) {
      throw new UnauthorizedException('Incorrect PIN');
    }
  }

  async resetTransactionPin(
    userId: string,
    currentPin: string,
    newPin: string,
    confirmNewPin: string,
  ): Promise<void> {
    const user = await this.usersService.findById(userId);
    if (!user.transactionPinHash) {
      throw new BadRequestException(
        'No transaction PIN set — use create instead',
      );
    }
    const currentHash = user.transactionPinHash;
    const currentMatches = await this.usersService.guardedVerify(
      userId,
      'pin',
      () => this.passwordService.verify(currentHash, currentPin),
      () => this.securityAlerts.lockout(user, 'pin'),
    );
    if (!currentMatches) {
      throw new UnauthorizedException('Current PIN is incorrect');
    }
    if (newPin !== confirmNewPin) {
      throw new BadRequestException("PINs don't match");
    }
    if (newPin === currentPin) {
      throw new BadRequestException(
        'New PIN must be different from your current PIN',
      );
    }
    const pinHash = await this.passwordService.hash(newPin);
    await this.usersService.setTransactionPin(userId, pinHash);
  }

  async changePassword(
    userId: string,
    sessionId: string,
    currentPassword: string,
    newPassword: string,
    confirmNewPassword: string,
  ): Promise<void> {
    const user = await this.usersService.findById(userId);
    const currentMatches = await this.usersService.guardedVerify(
      userId,
      'password',
      () => this.passwordService.verify(user.passwordHash, currentPassword),
      () => this.securityAlerts.lockout(user, 'password'),
    );
    if (!currentMatches) {
      throw new UnauthorizedException('Current password is incorrect');
    }
    if (newPassword !== confirmNewPassword) {
      throw new BadRequestException("Passwords don't match");
    }
    if (newPassword === currentPassword) {
      throw new BadRequestException(
        'New password must be different from your current password',
      );
    }
    const passwordHash = await this.passwordService.hash(newPassword);
    await this.usersService.updatePassword(userId, passwordHash);
    // Keep the session that just proved the current password alive; any
    // other lingering session (there shouldn't normally be one, given
    // single-session enforcement, but this is cheap defense-in-depth) ends
    // here rather than surviving next to the new password.
    await this.sessionsService.revokeAllForUserExcept(userId, sessionId);
    await this.tokensService.revokeAllRefreshTokensForUserExcept(
      userId,
      sessionId,
    );
  }

  refresh(refreshToken: string): Promise<TokenPair> {
    return this.tokensService.rotateRefreshToken(refreshToken);
  }

  async logout(userId: string, sessionId: string): Promise<void> {
    await this.sessionsService.revoke(sessionId, userId);
    await this.tokensService.revokeSession(sessionId);
  }

  async setReminders(userId: string, enabled: boolean) {
    await this.usersService.setEngagementOptOut(userId, !enabled);
    return { remindersEnabled: enabled };
  }

  async me(userId: string, deviceId?: string) {
    const user = await this.usersService.findById(userId);
    const device = deviceId
      ? await this.devicesService.findTrustedDevice(userId, deviceId)
      : null;
    return {
      id: user.id,
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      phone: user.phone,
      tier: user.tier,
      tierUpgradeStatus: user.tierUpgradeStatus,
      tierUpgradeSubmittedAt: user.tierUpgradeSubmittedAt,
      biometricLoginEnabled: device?.biometricLoginEnabled ?? false,
      biometricTransactionEnabled: device?.biometricTransactionEnabled ?? false,
      remindersEnabled: !user.engagementOptOut,
      ...progressOf(user),
    };
  }

  async addPhone(userId: string, rawPhone: string): Promise<{ phone: string }> {
    let phone: string;
    try {
      phone = normalizeNigerianPhone(rawPhone);
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }

    const existing = await this.usersService.findByPhone(phone);
    if (existing && existing.id !== userId) {
      throw new ConflictException(
        'This phone number is already linked to another account',
      );
    }

    await this.usersService.setPhone(userId, phone);
    const code = await this.otpService.generate(
      userId,
      OtpPurpose.PHONE_VERIFICATION,
    );
    // Delivery is now postoffice's job (queued over RabbitMQ) — this only
    // fails if the broker itself is unreachable, not if the SMS bounces, so
    // there's no send-result left here to purge the OTP over on failure.
    this.notificationPublisher.requestSms(
      phone,
      `Your Fiam verification code is ${code}. It expires in 5 minutes.`,
    );
    return { phone };
  }

  async resendPhoneOtp(userId: string): Promise<void> {
    const user = await this.usersService.findById(userId);
    if (!user.phone) {
      throw new BadRequestException('No phone number on file');
    }
    const code = await this.otpService.generate(
      userId,
      OtpPurpose.PHONE_VERIFICATION,
    );
    this.notificationPublisher.requestSms(
      user.phone,
      `Your Fiam verification code is ${code}. It expires in 5 minutes.`,
    );
  }

  async verifyPhoneOtp(
    userId: string,
    code: string,
  ): Promise<OnboardingProgress> {
    const isValid = await this.otpService.verify(
      userId,
      OtpPurpose.PHONE_VERIFICATION,
      code,
    );
    if (!isValid) {
      throw new UnauthorizedException('Invalid or expired code');
    }
    await this.usersService.markPhoneVerified(userId);
    const user = await this.usersService.findById(userId);
    return progressOf(user);
  }

  submitBvn(
    userId: string,
    bvn: string,
    dateOfBirth: string,
  ): Promise<{ otp?: string }> {
    return this.submitId(userId, 'bvn', bvn, dateOfBirth);
  }

  submitNin(
    userId: string,
    nin: string,
    dateOfBirth: string,
  ): Promise<{ otp?: string }> {
    return this.submitId(userId, 'nin', nin, dateOfBirth);
  }

  // Sign-up's identity check. The signup_id_type setting decides which ID is
  // accepted.
  private async submitId(
    userId: string,
    type: SignupIdType,
    id: string,
    dateOfBirth: string,
  ): Promise<{ otp?: string }> {
    const label = type.toUpperCase();
    const required = await this.usersService.signupIdType();
    if (type !== required) {
      const wanted = required.toUpperCase();
      throw new BadRequestException({
        statusCode: 400,
        // The app reads this and switches to the other ID.
        code: 'SIGNUP_ID_TYPE',
        message: `We can't verify with ${label} right now. Please use your ${wanted} instead. If you don't see that option, update the Fiam app.`,
      });
    }

    const user = await this.usersService.findById(userId);
    // Replacing a verified ID here would leave the new one marked verified
    // without its code ever being entered.
    if (isIdentityVerified(user)) {
      throw new ConflictException('Your identity is already verified');
    }

    const existing =
      type === 'nin'
        ? await this.usersService.findByNin(id)
        : await this.usersService.findByBvn(id);
    if (existing && existing.id !== userId) {
      throw new ConflictException(
        `This ${label} is already linked to another account`,
      );
    }

    const provider = type === 'nin' ? this.ninProvider : this.bvnProvider;
    const result = await provider.verify(id, {
      firstName: user.firstName,
      lastName: user.lastName,
    });
    if (!result.matched) {
      throw new BadRequestException(
        `${label} details do not match your registered name`,
      );
    }

    // Customer-entered DOB is canonical (it's what gets sent to VFD later),
    // but cross-check it against the provider's own returned DOB when
    // available — same spirit as the name-match check above, catching a
    // customer who fat-fingered their date of birth. A provider DOB we
    // can't parse doesn't block submission (format isn't guaranteed — see
    // normalizeDobToIso's doc comment); we just skip the cross-check and
    // trust the customer-entered value.
    if (result.dob) {
      try {
        const providerDob = normalizeDobToIso(result.dob);
        if (providerDob !== dateOfBirth) {
          throw new BadRequestException(
            `Date of birth does not match your registered ${label} details`,
          );
        }
      } catch (err) {
        if (err instanceof BadRequestException) {
          throw err;
        }
        this.logger.error(
          `Could not parse ${label} provider DOB for comparison (user ${userId}): ${(err as Error).message}`,
        );
      }
    }

    if (type === 'nin') {
      await this.usersService.setSignupNin(userId, id);
    } else {
      await this.usersService.setBvn(userId, id);
    }
    await this.usersService.setDateOfBirth(userId, dateOfBirth);
    // QoreID's lookup has no OTP dispatch of its own, so we generate our
    // own and text it to the phone the customer already verified.
    const otp = await this.otpService.generate(
      userId,
      type === 'nin'
        ? OtpPurpose.NIN_VERIFICATION
        : OtpPurpose.BVN_VERIFICATION,
    );
    if (user.phone) {
      this.notificationPublisher.requestSms(
        user.phone,
        `Your Fiam ${label} verification code is ${otp}. It expires in 5 minutes.`,
      );
    }
    return { ...devOtp(otp) };
  }

  verifyBvnOtp(userId: string, code: string): Promise<OnboardingProgress> {
    return this.verifyIdOtp(userId, 'bvn', code);
  }

  verifyNinOtp(userId: string, code: string): Promise<OnboardingProgress> {
    return this.verifyIdOtp(userId, 'nin', code);
  }

  // Not gated by the signup_id_type setting: a customer who already has a code may finish
  // even if the switch flips in between.
  private async verifyIdOtp(
    userId: string,
    type: SignupIdType,
    code: string,
  ): Promise<OnboardingProgress> {
    const isValid = await this.otpService.verify(
      userId,
      type === 'nin'
        ? OtpPurpose.NIN_VERIFICATION
        : OtpPurpose.BVN_VERIFICATION,
      code,
    );
    if (!isValid) {
      throw new UnauthorizedException('Invalid or expired code');
    }
    if (type === 'nin') {
      await this.usersService.markSignupNinVerified(userId);
    } else {
      await this.usersService.markBvnVerified(userId);
    }
    const user = await this.usersService.findById(userId);
    await this.maybeRequestPaymentProvisioning(user);
    return progressOf(user);
  }

  // ID verification and PIN-set are two independent completion paths for
  // the same precondition ("customer is ready for an NGN wallet") — either
  // one can be the one that finishes second, so both call this. The DB claim
  // (see UsersService.claimPaymentAccountProvisioning) ensures only one
  // publish ever happens per user.
  private async maybeRequestPaymentProvisioning(user: User): Promise<void> {
    if (!isIdentityVerified(user) || !user.transactionPinHash) {
      return;
    }
    const claimed = await this.usersService.claimPaymentAccountProvisioning(
      user.id,
    );
    if (!claimed) {
      return;
    }
    this.slack.kycCompleted(user);
    const verifiedId = verifiedIdOf(user);
    if (!verifiedId || !user.dateOfBirth) {
      this.logger.error(
        `Cannot request payment provisioning for user ${user.id}: missing BVN/NIN or dateOfBirth`,
      );
      return;
    }
    this.paymentProvisioningPublisher.requestNgnAccountProvisioning({
      messageId: randomUUID(),
      userId: user.id,
      currency: CurrencyCode.NGN,
      ...verifiedId,
      dateOfBirth: user.dateOfBirth,
      firstName: user.firstName,
      lastName: user.lastName,
      requestedAt: new Date().toISOString(),
    });
  }

  // Back-office retry for customers whose first provisioning request failed
  // (e.g. the provider rejected our credentials) — the one-shot claim in
  // maybeRequestPaymentProvisioning means nothing else ever re-publishes.
  // Re-checks the same preconditions and republishes without claiming; safe to
  // repeat because payment's consumer is idempotent (existing ACTIVE address
  // short-circuits, and the provider's "client exists" reply counts as success).
  async retryPaymentProvisioning(
    userId: string,
  ): Promise<{ queued: boolean; reason?: string }> {
    const user = await this.usersService.findById(userId);
    // Not ACTIVE-only: signup provisions while still finishing verification.
    if (
      user.status === UserStatus.SUSPENDED ||
      user.status === UserStatus.CLOSED
    ) {
      return { queued: false, reason: `Account is ${user.status}` };
    }
    const verifiedId = verifiedIdOf(user);
    if (!verifiedId || !user.dateOfBirth) {
      return { queued: false, reason: 'BVN or NIN is not verified' };
    }
    if (!user.transactionPinHash) {
      return { queued: false, reason: 'Transaction PIN is not set' };
    }
    this.paymentProvisioningPublisher.requestNgnAccountProvisioning({
      messageId: randomUUID(),
      userId: user.id,
      currency: CurrencyCode.NGN,
      ...verifiedId,
      dateOfBirth: user.dateOfBirth,
      firstName: user.firstName,
      lastName: user.lastName,
      requestedAt: new Date().toISOString(),
    });
    return { queued: true };
  }

  async requestPasswordReset(email: string): Promise<{ otp?: string }> {
    const user = await this.usersService.findByEmail(email);
    if (!user || user.status !== UserStatus.ACTIVE) {
      throw new BadRequestException('No account found with this email');
    }
    const otp = await this.otpService.generate(
      user.id,
      OtpPurpose.PASSWORD_RESET,
    );
    this.sendEmailOtp(
      user,
      otp,
      'Use this code to reset your Fiam password.',
      'Reset your password',
    );
    return { ...devOtp(otp) };
  }

  async verifyPasswordResetOtp(
    email: string,
    code: string,
  ): Promise<{ resetToken: string }> {
    const user = await this.usersService.findByEmail(email);
    if (!user) {
      throw new UnauthorizedException('Invalid or expired code');
    }
    const isValid = await this.otpService.verify(
      user.id,
      OtpPurpose.PASSWORD_RESET,
      code,
    );
    if (!isValid) {
      throw new UnauthorizedException('Invalid or expired code');
    }
    const resetToken = await this.tokensService.issuePasswordResetToken(
      user.id,
    );
    return { resetToken };
  }

  async confirmPasswordReset(
    resetToken: string,
    newPassword: string,
  ): Promise<void> {
    const userId =
      await this.tokensService.consumePasswordResetToken(resetToken);
    const passwordHash = await this.passwordService.hash(newPassword);
    await this.usersService.updatePassword(userId, passwordHash);
    // A password reset is a strong signal the account may have been
    // compromised — sign every existing session out rather than leaving a
    // possibly-stolen session alive next to the new password.
    await this.sessionsService.revokeAllForUser(userId);
    await this.tokensService.revokeAllRefreshTokensForUser(userId);
  }
}
