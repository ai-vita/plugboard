export function PlaceholderPage({ title, issue }: { title: string; issue: number }) {
  return (
    <div className="grid gap-2">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="text-sm text-muted-foreground">Not built yet: issue #{issue} adds this page.</p>
    </div>
  );
}
