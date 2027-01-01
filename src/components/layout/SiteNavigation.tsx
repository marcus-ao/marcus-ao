import type { SearchDefaultItem } from '@/lib/search/pagefind-index';
import SearchCommandDialog from '@/components/search/SearchCommandDialog';
import { cn } from '@/lib/utils/cn';
import { PAGE_CONTAINER_CLASS } from './page-container';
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
      className={cn(PAGE_CONTAINER_CLASS, 'flex flex-wrap items-center')}
      aria-label="Main navigation"
    >
      <NavLinks />
      <SearchCommandDialog revision={revision} defaultItems={defaultItems} />
      <ThemeToggle />
    </nav>
  );
}
