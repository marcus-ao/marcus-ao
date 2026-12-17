import type { SearchDefaultItem } from '@/lib/search/pagefind-index';
import SearchCommandDialog from '@/components/search/SearchCommandDialog';
import NavLinks from './NavLinks';
import ThemeToggle from './ThemeToggle';

export default function SiteNavigation({
  revision,
  defaultItems = [],
}: {
  revision?: string;
  defaultItems?: SearchDefaultItem[];
}) {
  return (
    <nav
      className="mx-auto flex w-full max-w-5xl flex-wrap items-center box-border pl-[max(1.25rem,env(safe-area-inset-left))] pr-[max(1.25rem,env(safe-area-inset-right))] compact:pl-[max(15px,env(safe-area-inset-left))] compact:pr-[max(15px,env(safe-area-inset-right))] narrow:pl-[max(10px,env(safe-area-inset-left))] narrow:pr-[max(10px,env(safe-area-inset-right))]"
      aria-label="Main navigation"
    >
      <NavLinks />
      <SearchCommandDialog revision={revision} defaultItems={defaultItems} />
      <ThemeToggle />
    </nav>
  );
}
