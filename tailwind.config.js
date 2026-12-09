/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./public/**/*.{html,js}'],
  theme: {
    extend: {
      colors: {
        ink: '#0F1B2D',
        paper: '#ECEFF3',
        line: '#D5DBE3',
        muted: '#5B6778',
        accent: { DEFAULT: '#0B7A75', dark: '#095F5B', soft: '#DDF1EF' },
        warn: { DEFAULT: '#B4380F', soft: '#FBE9E2' },
      },
      fontFamily: {
        sans: ['"Bricolage Grotesque"', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
    },
  },
  plugins: [],
};
