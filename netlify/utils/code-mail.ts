import { MAIL_LOGO_HEIGHT, MAIL_LOGO_PNG, MAIL_LOGO_WIDTH } from './mail-logo';

// The email of a sign-in code: its subject has the code (iOS offers it from Mail in the field of the code, its
// autocomplete one-time-code), its text and its HTML say what to do with it and what if it wasn't asked for. The HTML
// looks like the synth: its logo on top (the knob and the name as its header writes them, one picture: a mail client
// has neither its font nor text clipped to a gradient), the code on a dark screen of it, under it in grey why it came,
// the Privacy Policy and the address to write to about one's data. Its one picture goes with it (an inline attachment,
// cid:), no link but the site's and that address: a mail client loads nothing, the sender tracks nothing
export const CODE_MAIL_FROM = { email: 'no-reply@qvantor.org', name: 'Chisper' };

// a code: 6 digits, 10 minutes (auth.ts gives them to Better Auth)
export const CODE_LENGTH = 6;
export const CODE_TTL_SECONDS = 600;

const MINUTES = CODE_TTL_SECONDS / 60;

const SITE = 'https://chisper.qvantor.org';
// the Privacy Policy in English (PRIVACY_PATHS of apps/site/src/manual/pages.ts) and its address (PRIVACY_EMAIL of
// apps/site/src/i18n/locales.ts)
const PRIVACY_URL = `${SITE}/privacy/`;
const PRIVACY_EMAIL = 'privacy@qvantor.org';

// the grey lines at the bottom: why the email came (in the HTML a sign-in that never breaks at its hyphen), the
// privacy, whose it is (the year it is sent)
const WHY = 'You got this email because someone asked for a sign-in code for this address in Chisper.';
const NO_REPLY = "It was sent automatically, so please don't reply to it.";
const PRIVACY =
  'We respect your privacy. If you gave us your personal data, we process it as described in our';
const ASK = 'To ask what we keep about you or to have it deleted, write to';
const owner = () => `© ${new Date().getUTCFullYear()} Qvantor`;

// the content id of the logo: the src of its <img> is cid:<it>
const LOGO_ID = 'chisper-logo';

// the colors of the synth (theme of @chisper/ui-kit: functions don't import it)
const COLORS = {
  page: '#ecf0f1',
  line: '#bdc3c7',
  muted: '#7f8c8d',
  text: '#2c3e50',
  screen: '#121A22',
  screenLabel: '#5A7FA4',
  green: '#2ecc71',
};

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

export const codeMail = (code: string) => {
  const subject = `Your Chisper code: ${code}`;
  const text = [
    `Your Chisper code: ${code}`,
    '',
    `Enter it in Chisper to sign in. It works for ${MINUTES} minutes, and only the latest code you asked for works.`,
    '',
    "If you didn't ask for it, ignore this email: no one can sign in without the code.",
    '',
    '--',
    `${WHY} ${NO_REPLY}`,
    '',
    `${PRIVACY} Privacy Policy (${PRIVACY_URL}). ${ASK} ${PRIVACY_EMAIL}.`,
    '',
    `${owner()} · Chisper, ${SITE}`,
  ].join('\n');
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light only" />
    <meta name="supported-color-schemes" content="light only" />
    <title>${escapeHtml(subject)}</title>
  </head>
  <body style="margin:0;padding:0;background:${COLORS.page}">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">Your code: ${escapeHtml(code)} · it works for ${MINUTES} minutes</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${COLORS.page}">
      <tr>
        <td align="center" style="padding:32px 16px">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px;font-family:${FONT};color:${COLORS.text}">
            <tr>
              <td>
                <img src="cid:${LOGO_ID}" width="${MAIL_LOGO_WIDTH}" height="${MAIL_LOGO_HEIGHT}" alt="Chisper by Qvantor" style="display:block;border:0;width:${MAIL_LOGO_WIDTH}px;height:${MAIL_LOGO_HEIGHT}px" />
              </td>
            </tr>
            <tr>
              <td style="padding-top:24px">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#ffffff;border:1px solid ${COLORS.line};border-radius:6px">
                  <tr>
                    <td style="padding:10px">
                      <div style="padding:3px 8px;background:${COLORS.line};border-radius:3px;color:#ffffff;font-size:12px;line-height:16px;font-weight:700;letter-spacing:0.5px">SIGN-IN CODE</div>
                      <div style="margin-top:10px;padding:10px 12px 20px;background:${COLORS.screen};border-radius:4px;box-shadow:inset 0 1px 3px rgba(0,0,0,0.5)">
                        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                          <tr>
                            <td style="font-size:10px;line-height:12px;font-weight:700;letter-spacing:1px;color:${COLORS.screenLabel}">CODE</td>
                            <td align="right" style="font-size:10px;line-height:12px;font-weight:700;letter-spacing:1px;color:${COLORS.screenLabel}">${MINUTES} MIN</td>
                          </tr>
                          <tr>
                            <td colspan="2" align="center" style="padding:12px 0 0 10px;font-family:${MONO};font-size:38px;line-height:44px;font-weight:700;letter-spacing:10px;color:${COLORS.green};text-shadow:0 0 8px rgba(46,204,113,0.55)">${escapeHtml(code)}</td>
                          </tr>
                        </table>
                      </div>
                      <p style="margin:18px 6px 10px;font-size:15px;line-height:1.5">Enter it in Chisper to sign in. It works for ${MINUTES} minutes, and only the latest code you asked for works.</p>
                      <p style="margin:0 6px 6px;font-size:13px;line-height:1.5;color:${COLORS.muted}">If you didn't ask for it, ignore this email: no one can sign in without the code.</p>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td align="center" style="padding:28px 16px 0;font-size:12px;line-height:18px;color:${COLORS.muted}">
                <p style="margin:0 0 12px">${WHY.replace('sign-in', 'sign&#8209;in')} ${NO_REPLY}</p>
                <p style="margin:0 0 20px">${PRIVACY} <a href="${PRIVACY_URL}" style="color:${COLORS.muted};text-decoration:underline">Privacy Policy</a>. ${ASK} <a href="mailto:${PRIVACY_EMAIL}" style="color:${COLORS.muted};text-decoration:underline">${PRIVACY_EMAIL}</a>.</p>
                <p style="margin:0">${owner()} · <a href="${SITE}" style="color:${COLORS.muted};text-decoration:underline">chisper.qvantor.org</a></p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
`;
  // the fields of an attachment of Mailtrap's Send API
  const attachments = [
    {
      content: MAIL_LOGO_PNG,
      filename: 'chisper.png',
      type: 'image/png',
      disposition: 'inline',
      content_id: LOGO_ID,
    },
  ];
  return { subject, text, html, attachments };
};
