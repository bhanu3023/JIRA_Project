import DotLoader from '@/components/ui/DotLoader';

// Shown immediately while a space route segment is loading, so navigation
// gives feedback instead of leaving the previous page on screen.
export default function SpaceLoading() {
  return <DotLoader className="h-64" />;
}
