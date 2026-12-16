import type { Metadata } from 'next';
import { Plus_Jakarta_Sans, DM_Sans, JetBrains_Mono } from 'next/font/google';
import './globals.css';

const plusJakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  variable: '--font-display',
  display: 'swap',
});

const dmSans = DM_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-sans',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'CortexOS Mission Control',
  description:
    'Tier-1 AI Desktop Operating Layer that continuously monitors system telemetry, diagnoses bottlenecks, organizes files, automates workflows, and executes optimizations.',
  openGraph: {
    title: 'CortexOS Mission Control',
    description:
      'Tier-1 AI Desktop Operating Layer that continuously monitors system telemetry, diagnoses bottlenecks, organizes files, automates workflows, and executes optimizations.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'CortexOS Mission Control',
    description:
      'Tier-1 AI Desktop Operating Layer that continuously monitors system telemetry, diagnoses bottlenecks, organizes files, automates workflows, and executes optimizations.',
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${plusJakarta.variable} ${dmSans.variable} ${jetbrainsMono.variable} dark`}
    >
      <body
        suppressHydrationWarning
        className="bg-[#0B1020] text-[#F8FAFC] font-sans antialiased selection:bg-[#4F8CFF]/30 selection:text-white"
      >
        {children}
      </body>
    </html>
  );
}
