import type { Metadata } from 'next';
import { Bricolage_Grotesque, Hanken_Grotesk } from 'next/font/google';
import './globals.css';

const display = Bricolage_Grotesque({ subsets: ['latin', 'latin-ext'], variable: '--font-display', display: 'swap' });
const body = Hanken_Grotesk({ subsets: ['latin', 'latin-ext'], variable: '--font-body', display: 'swap' });

export const metadata: Metadata = {
  title: { default: 'Bit Pazarı - canlı mezat ve ikinci el pazaryeri', template: '%s · Bit Pazarı' },
  description: 'Antika, koleksiyon ve ikinci el ürünlerde canlı mezat ve sabit fiyatlı satış.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="tr" className={`${display.variable} ${body.variable}`}>
      <body>{children}</body>
    </html>
  );
}
