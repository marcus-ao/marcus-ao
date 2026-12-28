import { preload } from 'react-dom';
import EmailButton from '@/components/common/EmailButton';
import SocialIcon from '@/components/common/SocialIcon';
import Image from 'next/image';
import { getPublicationVersion } from '@/lib/content/server';
import { createPageMetadata } from '@/lib/utils/metadata';
import { siteDescription, siteTitle } from '@/lib/config/site';

export const metadata = createPageMetadata({
  title: siteTitle,
  description: siteDescription,
  type: 'website',
  url: '/',
});

type SocialLink =
  | { name: string; icon: string; email: string; url?: never }
  | { name: string; icon: string; url: string; email?: never };

const profileData = {
  name: "Marcus Ao",
  title: "Data Scientist · Technophile · Vibe Coder",
  bio: "Hi there, I'm Marcus — a data scientist working at the intersection of data, machine learning, and AI. These days I spend my hours turning messy, real-world data into clear and useful insight, and my spare time learning, building, and writing. This little corner of the web is where I share technical notes, reading reflections, and joys of a curious life.",
  image: "/marcusao.webp",
  caption: "Sharing love, thoughts, and joys through life.",
  socialLinks: [
    { name: "Email", icon: "/mail.svg", email: "soulboymarcus@gmail.com" },
    { name: "GitHub", icon: "/github.svg", url: "https://github.com/marcus-ao" },
    { name: "Telegram", icon: "/telegram.svg", url: "https://t.me/marcus_ao" }
  ] satisfies SocialLink[]
};

export default function Home() {
  preload('/fonts/fraunces-latin.woff2', { as: 'font', type: 'font/woff2', crossOrigin: 'anonymous' });
  const { imageQuery } = getPublicationVersion();
  return (
    <>
      <main id="main-content" tabIndex={-1} className="flex w-full flex-1 items-center box-border px-6 py-8 compact:px-5 compact:py-6 narrow:px-4" lang="en-US">
        <div className="mx-auto flex w-full max-w-3xl items-center gap-12 max-[900px]:gap-10 compact:flex-col-reverse compact:gap-7 compact:text-center">
          <div className="content min-w-0 flex-1 animate-[fade-up_0.55s_var(--ease-standard)_both] motion-reduce:animate-none">
            <h1 className="font-serif text-[clamp(2rem,1.2rem_+_3vw,2.75rem)] font-semibold leading-[1.08] tracking-[-0.02em] text-foreground">
              {profileData.name}
            </h1>
            <p className="mt-3 font-sans text-[0.78rem] font-semibold uppercase text-muted-foreground">
              {profileData.title}
            </p>
            <p className="mt-5 max-w-[34rem] font-sans text-[1.05rem] leading-[1.75] text-foreground compact:mx-auto narrow:text-base">
              {profileData.bio}
            </p>
          </div>
          <div className="image-container relative aspect-[4/5] w-[248px] shrink-0 overflow-hidden rounded-2xl bg-accent shadow-[var(--shadow-2)] transition-[translate,box-shadow] duration-300 ease-[var(--ease-standard)] after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-inset after:ring-black/[0.08] dark:after:ring-white/[0.1] motion-safe:hover:-translate-y-1 hover:shadow-[var(--shadow-3)] animate-[fade-up_0.55s_var(--ease-standard)_0.08s_both] motion-reduce:animate-none motion-reduce:transition-none compact:w-[220px] narrow:w-[200px]">
            <Image
              src={profileData.image + imageQuery}
              unoptimized={process.env.NODE_ENV === 'development'}
              alt={profileData.name}
              fill
              sizes="(max-width: 480px) 200px, (max-width: 768px) 220px, 248px"
              className="object-cover object-[center_22%]"
              preload
            />
          </div>
        </div>
      </main>

      <footer className="mt-auto w-full box-border px-6 pb-7 compact:px-5 narrow:px-4">
        <div className="mb-6 text-center narrow:mb-5">
          <h2 className="mb-4 font-serif text-[1.4rem] font-semibold text-foreground narrow:text-[1.25rem]">Let's Connect :)</h2>
          {profileData.socialLinks.map((link) => (
            'email' in link ? (
              <EmailButton
                key={link.name}
                name={link.name}
                icon={link.icon}
                email={link.email ?? ''}
              />
            ) : (
              <a
                key={link.name}
                href={link.url}
                title={link.name}
                aria-label={`${link.name} (opens in a new tab)`}
                target="_blank"
                rel="noopener noreferrer"
                className="social-link mx-2.5 inline-flex min-h-11 min-w-11 items-center justify-center no-underline compact:mx-2 narrow:mx-1.5"
              >
                <SocialIcon src={link.icon} />
              </a>
            )
          ))}
        </div>

        <div className="w-full border-t border-border pt-5 text-center">
          <p className="m-0 p-0 text-[0.9rem] text-muted-foreground narrow:text-[0.8rem]">{profileData.caption}</p>
        </div>
      </footer>
    </>
  );
}
