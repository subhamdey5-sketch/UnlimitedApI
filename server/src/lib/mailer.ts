import tls from 'node:tls';
import type { AppEnv } from '../config/env.js';
import type { TokenDispatchPayload, TokenDispatcher } from '../services/auth.service.js';

export interface MailContent {
  subject: string;
  text: string;
  html: string;
}

export interface SmtpSendOptions {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Builds a customized, branded password-reset email sent from rasmiranjandhal0@gmail.com.
 */
export function buildPasswordResetEmail(params: {
  recipientEmail: string;
  resetUrl: string;
  expiresMinutes: number;
  supportEmail: string;
}): MailContent {
  const safeRecipient = escapeHtml(params.recipientEmail);
  const safeUrl = escapeHtml(params.resetUrl);
  const safeSupport = escapeHtml(params.supportEmail);
  const mins = String(params.expiresMinutes);

  const subject = 'Reset your PR Review Copilot & AI CTO password';

  const text = [
    `Hello ${params.recipientEmail},`,
    '',
    'We received a request to reset the password for your PR Review Copilot & AI CTO account.',
    '',
    `Reset your password (valid for ${mins} minutes):`,
    params.resetUrl,
    '',
    'If you did not request a password reset, you can safely ignore this email—your password has not been changed.',
    '',
    `Need help? Contact ${params.supportEmail}`,
    'Sent by PR Review Copilot (rasmiranjandhal0@gmail.com)',
  ].join('\n');

  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:0;background-color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">
            <tr>
              <td style="background-color:#4f46e5;padding:24px 28px;color:#ffffff;">
                <p style="margin:0;font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#e0e7ff;">PR Review Copilot &amp; AI CTO</p>
                <h1 style="margin:6px 0 0;font-size:22px;line-height:1.3;font-weight:700;">Password Reset Request</h1>
              </td>
            </tr>
            <tr>
              <td style="padding:28px;">
                <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#334155;">
                  Hi <strong>${safeRecipient}</strong>,
                </p>
                <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#334155;">
                  We received a request to reset the password for your account. Click the button below to choose a new password. This single-use link expires in <strong>${mins} minutes</strong>.
                </p>
                <p style="margin:0 0 24px;text-align:center;">
                  <a href="${safeUrl}" style="display:inline-block;background-color:#4f46e5;color:#ffffff;text-decoration:none;font-size:15px;font-weight:600;padding:12px 24px;border-radius:10px;">
                    Reset My Password
                  </a>
                </p>
                <p style="margin:0 0 8px;font-size:13px;color:#64748b;">
                  Or copy and paste this link into your browser:
                </p>
                <p style="margin:0 0 20px;padding:10px 12px;background-color:#f1f5f9;border-radius:8px;font-size:12px;word-break:break-all;color:#334155;">
                  ${safeUrl}
                </p>
                <hr style="border:none;border-top:1px solid #e2e8f0;margin:20px 0;" />
                <p style="margin:0;font-size:12px;line-height:1.5;color:#64748b;">
                  If you did not request this password reset, you can safely ignore this email. Questions? Reach us at <a href="mailto:${safeSupport}" style="color:#4f46e5;">${safeSupport}</a>.
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject, text, html };
}

/**
 * Builds an email-verification message for newly registered accounts.
 */
export function buildEmailVerificationEmail(params: {
  recipientEmail: string;
  verifyUrl: string;
  expiresMinutes: number;
}): MailContent {
  const safeRecipient = escapeHtml(params.recipientEmail);
  const safeUrl = escapeHtml(params.verifyUrl);
  const mins = String(params.expiresMinutes);

  const subject = 'Verify your PR Review Copilot email address';
  const text = [
    `Welcome ${params.recipientEmail},`,
    '',
    `Please verify your email address within ${mins} minutes:`,
    params.verifyUrl,
  ].join('\n');

  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:24px;background-color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
    <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;padding:28px;">
      <h1 style="margin:0 0 12px;font-size:20px;color:#0f172a;">Verify your email</h1>
      <p style="margin:0 0 18px;font-size:15px;line-height:1.6;color:#334155;">
        Hi <strong>${safeRecipient}</strong>, confirm your email address within <strong>${mins} minutes</strong>:
      </p>
      <p style="margin:0 0 18px;">
        <a href="${safeUrl}" style="display:inline-block;background:#4f46e5;color:#ffffff;text-decoration:none;font-weight:600;padding:11px 20px;border-radius:10px;">
          Verify Email
        </a>
      </p>
      <p style="margin:0;font-size:12px;color:#64748b;word-break:break-all;">${safeUrl}</p>
    </div>
  </body>
</html>`;

  return { subject, text, html };
}

function dotStuff(raw: string): string {
  return raw.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
}

function extractEmailAddress(fromHeader: string): string {
  const match = /<([^>]+)>/.exec(fromHeader);
  return (match?.[1] ?? fromHeader).trim();
}

/**
 * Zero-dependency SMTPS (TLS on port 465) sender compatible with Gmail App Passwords.
 */
export async function sendSmtpMail(options: SmtpSendOptions): Promise<void> {
  const boundary = `----=_Part_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const envelopeFrom = extractEmailAddress(options.from);
  const mimeMessage = [
    `From: ${options.from}`,
    `To: ${options.to}`,
    `Subject: ${options.subject}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    options.text,
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    options.html,
    '',
    `--${boundary}--`,
  ].join('\r\n');

  await new Promise<void>((resolve, reject) => {
    const socket = tls.connect({
      host: options.host,
      port: options.port,
      servername: options.host,
    });

    socket.setTimeout(15_000);

    let buffer = '';
    let settled = false;
    let step = 0;

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(err);
    };

    const sendLine = (line: string): void => {
      socket.write(`${line}\r\n`);
    };

    const handleSmtpLine = (code: number, fullLine: string): void => {
      if (code >= 400) {
        fail(new Error(`SMTP error (${String(code)}): ${fullLine}`));
        return;
      }

      if (step === 0 && code === 220) {
        step = 1;
        sendLine('EHLO localhost');
      } else if (step === 1 && code === 250) {
        step = 2;
        sendLine('AUTH LOGIN');
      } else if (step === 2 && code === 334) {
        step = 3;
        sendLine(Buffer.from(options.user, 'utf8').toString('base64'));
      } else if (step === 3 && code === 334) {
        step = 4;
        sendLine(Buffer.from(options.pass, 'utf8').toString('base64'));
      } else if (step === 4 && code === 235) {
        step = 5;
        sendLine(`MAIL FROM:<${envelopeFrom}>`);
      } else if (step === 5 && code === 250) {
        step = 6;
        sendLine(`RCPT TO:<${options.to}>`);
      } else if (step === 6 && code === 250) {
        step = 7;
        sendLine('DATA');
      } else if (step === 7 && code === 354) {
        step = 8;
        socket.write(`${dotStuff(mimeMessage)}\r\n.\r\n`);
      } else if (step === 8 && code === 250) {
        step = 9;
        sendLine('QUIT');
        settled = true;
        socket.end();
        resolve();
      }
    };

    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\r\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (line.length < 3) continue;
        // Multi-line SMTP responses have '-' at index 3; wait for final space line
        if (line.length > 3 && line[3] === '-') continue;
        const code = Number.parseInt(line.slice(0, 3), 10);
        if (!Number.isNaN(code)) {
          handleSmtpLine(code, line);
        }
      }
    });

    socket.on('timeout', () => {
      fail(new Error('SMTP connection timed out'));
    });

    socket.on('error', (err: unknown) => {
      fail(err instanceof Error ? err : new Error('SMTP socket error'));
    });
  });
}

/**
 * Creates a TokenDispatcher that sends customized HTML emails via Gmail SMTP when SMTP_PASS is set.
 */
export function createAuthEmailDispatcher(
  env: AppEnv,
  sender: (options: SmtpSendOptions) => Promise<void> = sendSmtpMail,
): TokenDispatcher {
  return async (payload: TokenDispatchPayload): Promise<void> => {
    const baseUrl = env.CLIENT_ORIGIN.replace(/\/+$/, '');
    const targetUrl =
      payload.purpose === 'password_reset'
        ? `${baseUrl}/reset-password?token=${encodeURIComponent(payload.token)}`
        : `${baseUrl}/verify-email?token=${encodeURIComponent(payload.token)}`;

    const mail =
      payload.purpose === 'password_reset'
        ? buildPasswordResetEmail({
            recipientEmail: payload.email,
            resetUrl: targetUrl,
            expiresMinutes: 30,
            supportEmail: env.LEGAL_CONTACT_EMAIL,
          })
        : buildEmailVerificationEmail({
            recipientEmail: payload.email,
            verifyUrl: targetUrl,
            expiresMinutes: 30,
          });

    if (!env.SMTP_PASS) {
      if (env.NODE_ENV === 'development') {
        console.info(`[auth:${payload.purpose}] ${targetUrl}`);
      }
      return;
    }

    await sender({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      user: env.SMTP_USER,
      pass: env.SMTP_PASS,
      from: env.SMTP_FROM,
      to: payload.email,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
    });
  };
}
