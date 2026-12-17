import { MailError, sendCodeMail } from './auth-mail';
import { codeMail } from './code-mail';
import { MAIL_LOGO_HEIGHT, MAIL_LOGO_WIDTH } from './mail-logo';

let fetchMock: jest.SpyInstance;

beforeEach(() => {
  process.env.MAILTRAP_API_TOKEN = 'mailtrap-token';
  fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
});

afterEach(() => {
  jest.restoreAllMocks();
  delete process.env.MAILTRAP_API_TOKEN;
});

it('sends the code from no-reply@qvantor.org through the API of Mailtrap', async () => {
  await sendCodeMail('someone@example.com', '123456');
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe('https://send.api.mailtrap.io/api/send');
  expect(init.method).toBe('POST');
  expect(init.headers).toEqual({
    Authorization: 'Bearer mailtrap-token',
    'Content-Type': 'application/json',
  });
  const body = JSON.parse(init.body);
  expect(body).toEqual({
    from: { email: 'no-reply@qvantor.org', name: 'Chisper' },
    to: [{ email: 'someone@example.com' }],
    subject: 'Your Chisper code: 123456',
    text: expect.stringContaining('123456'),
    html: expect.stringContaining('123456'),
    attachments: [
      {
        content: expect.any(String),
        filename: 'chisper.png',
        type: 'image/png',
        disposition: 'inline',
        content_id: 'chisper-logo',
      },
    ],
    category: 'sign-in code',
  });
});

it.each([
  [
    'an answer of an error',
    () => fetchMock.mockResolvedValue(new Response('{}', { status: 401 })),
    401,
    'refused',
  ],
  [
    'no answer',
    () => fetchMock.mockRejectedValue(new Error('someone@example.com 123456')),
    null,
    'unreachable',
  ],
])('fails on %s, naming neither the address nor the code', async (_, fail, status, reason) => {
  fail();
  const error = await sendCodeMail('someone@example.com', '123456').catch((e: unknown) => e);
  expect(error).toBeInstanceOf(MailError);
  expect(error).toMatchObject({ name: 'MailError', status, reason });
  expect((error as MailError).message).not.toMatch(/someone|123456/);
});

it('fails without its token, sending nothing', async () => {
  delete process.env.MAILTRAP_API_TOKEN;
  const error = await sendCodeMail('someone@example.com', '123456').catch((e: unknown) => e);
  expect(error).toBeInstanceOf(MailError);
  expect(error).toMatchObject({
    status: null,
    reason: 'unconfigured',
    message: 'The email service has no token',
  });
  expect(fetchMock).not.toHaveBeenCalled();
});

describe('the email of a code', () => {
  const { subject, text, html } = codeMail('042137');

  it('tells the code, how long it lasts and what to do with one not asked for', () => {
    expect(subject).toBe('Your Chisper code: 042137');
    for (const body of [text, html]) {
      expect(body).toContain('042137');
      expect(body).toMatch(/10 minutes/);
      expect(body).toMatch(/didn.t ask for it/);
    }
  });

  const { attachments } = codeMail('042137');

  it('its one picture is the logo it carries: nothing loaded, no script, no link but the site and its address of privacy', () => {
    const sources = [...html.matchAll(/<img[^>]*\ssrc="([^"]+)"/g)].map(([, src]) => src);
    expect(sources).toEqual(['cid:chisper-logo']);
    expect(html.match(/<img/g)).toHaveLength(1);
    expect(html).not.toMatch(/<script|url\(/i);
    const links = [...html.matchAll(/href="([^"]+)"/g)].map(([, href]) => href);
    expect(
      links.every(
        (href) =>
          href === 'mailto:privacy@qvantor.org' || new URL(href).origin === 'https://chisper.qvantor.org'
      )
    ).toBe(true);
  });

  it('says at the bottom why it came, not to reply, and where the Privacy Policy and its address are', () => {
    for (const body of [text, html]) {
      expect(body).toMatch(/asked for a sign(-|&#8209;)in code for this address/);
      expect(body).toMatch(/don.t reply/);
      expect(body).toContain('https://chisper.qvantor.org/privacy/');
      expect(body).toContain('privacy@qvantor.org');
      expect(body).toContain(`© ${new Date().getUTCFullYear()} Qvantor`);
    }
    expect(html).toContain('href="mailto:privacy@qvantor.org"');
  });

  it('carries the logo as an inline PNG twice the size it is shown at, under the id its picture names', () => {
    expect(attachments).toHaveLength(1);
    const [logo] = attachments;
    expect(logo).toMatchObject({ disposition: 'inline', content_id: 'chisper-logo', type: 'image/png' });
    const png = Buffer.from(logo.content, 'base64');
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    // the width and the height of its IHDR
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([2 * MAIL_LOGO_WIDTH, 2 * MAIL_LOGO_HEIGHT]);
    expect(html).toContain(`width="${MAIL_LOGO_WIDTH}" height="${MAIL_LOGO_HEIGHT}"`);
  });

  it('writes the code on its screen as one text: it copies whole', () => {
    expect(html).toMatch(/>042137<\/td>/);
  });
});
