import { CODE_MAIL_FROM, codeMail } from './code-mail';

// Mailtrap's Email Sending API: a token of its own for production (sending from qvantor.org only, its open and click
// tracking off), MAILTRAP_API_TOKEN of the Production context of Netlify
const MAILTRAP_URL = 'https://send.api.mailtrap.io/api/send';
const TIMEOUT_MS = 8000;

// an email that didn't go out: the status of the service (its quota, a token it refuses) or why there is none (no
// token here, no answer); its message names neither the address nor the code (it may reach a log)
export class MailError extends Error {
  constructor(
    readonly status: number | null,
    readonly reason: 'unconfigured' | 'unreachable' | 'refused' = status === null ? 'unreachable' : 'refused'
  ) {
    super(
      reason === 'unconfigured'
        ? 'The email service has no token'
        : status === null
          ? 'The email service did not answer'
          : `The email service answered ${status}`
    );
    this.name = 'MailError';
  }
}

// sends the code of a sign-in to an address
export const sendCodeMail = async (email: string, code: string) => {
  const token = process.env.MAILTRAP_API_TOKEN;
  if (!token) throw new MailError(null, 'unconfigured');
  const { subject, text, html, attachments } = codeMail(code);
  let response: Response;
  try {
    response = await fetch(MAILTRAP_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: CODE_MAIL_FROM,
        to: [{ email }],
        subject,
        text,
        html,
        attachments,
        category: 'sign-in code',
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new MailError(null);
  }
  if (!response.ok) throw new MailError(response.status);
};
