import { randomInt } from 'node:crypto';
import svgCaptcha from 'svg-captcha';

const glyphColors = ['#1d63c5', '#087a54', '#952fa6', '#b34412'];

export function createCaptchaImage() {
  const { text, data } = svgCaptcha.create({
    size: 4,
    ignoreChars: '0o1i',
    noise: 2,
    color: true,
    background: '#fff',
  });

  // Match filled glyphs only. The generator draws noise with fill="none".
  let nextColor = randomInt(glyphColors.length);
  const image = data.replaceAll(/<path fill="#[\da-f]{6}"/gi, () => {
    const color = glyphColors[nextColor];
    nextColor = (nextColor + 1) % glyphColors.length;
    return `<path fill="${color}" stroke="${color}" stroke-width="1" stroke-linejoin="round"`;
  });
  return { text, data: image };
}
