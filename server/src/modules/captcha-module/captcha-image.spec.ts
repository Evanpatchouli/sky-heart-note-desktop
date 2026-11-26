import { createCaptchaImage } from './captcha-image';

function contrastAgainstWhite(hex: string) {
  const [red, green, blue] = [1, 3, 5].map((offset) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 1.05 / (0.2126 * red + 0.7152 * green + 0.0722 * blue + 0.05);
}

it('四个验证码字符颜色各异，同色粗描边在白底上保持清晰', () => {
  const { data } = createCaptchaImage();
  const colors = [
    ...data.matchAll(
      /<path fill="(#[\da-f]{6})" stroke="\1" stroke-width="1" stroke-linejoin="round"/gi,
    ),
  ].map((match) => match[1]);
  expect(colors).toHaveLength(4);
  expect(new Set(colors).size).toBe(4);
  for (const color of colors) {
    expect(new Set(color.slice(1).match(/../g)).size).toBeGreaterThan(1);
    expect(contrastAgainstWhite(color)).toBeGreaterThanOrEqual(4.5);
  }
});
