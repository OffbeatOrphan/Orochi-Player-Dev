export function SearchPage() {
  return (
    <main className="search-page">
      <input
        type="search"
        className="search-box"
        aria-label="Search movies and series"
        placeholder="Search movies and series"
        autoFocus
      />
    </main>
  );
}
