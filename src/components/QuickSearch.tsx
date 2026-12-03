"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  QUICK_SEARCH_GROUPS,
  searchQuickSearch,
  type QuickSearchEntry,
  type QuickSearchResult,
} from "@/lib/quick-search";

export function QuickSearch({ entries }: { entries: QuickSearchEntry[] }) {
  const router = useRouter();
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const results = useMemo(() => searchQuickSearch(entries, query), [entries, query]);
  const selectedIndex = activeIndex >= 0 && activeIndex < results.length ? activeIndex : -1;

  useEffect(() => {
    if (isOpen) inputRef.current?.focus();
  }, [isOpen]);

  useEffect(() => {
    function onPopState() {
      setIsOpen(false);
      setQuery("");
      setActiveIndex(-1);
      triggerRef.current?.focus();
    }

    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    function onShortcut(event: KeyboardEvent) {
      if (
        isOpen ||
        event.key !== "/" ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      ) {
        return;
      }

      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
      ) {
        return;
      }

      event.preventDefault();
      setIsOpen(true);
    }

    document.addEventListener("keydown", onShortcut);
    return () => document.removeEventListener("keydown", onShortcut);
  }, [isOpen]);

  function closeSearch(restoreFocus = true) {
    setIsOpen(false);
    setQuery("");
    setActiveIndex(-1);
    if (restoreFocus) triggerRef.current?.focus();
  }

  function chooseResult(result: QuickSearchResult) {
    closeSearch(false);
    router.push(result.href);
  }

  function onDialogKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeSearch();
      return;
    }

    if (event.key === "Tab") {
      if (event.shiftKey && event.target === closeRef.current) {
        event.preventDefault();
        inputRef.current?.focus();
      } else if (!event.shiftKey && event.target === inputRef.current) {
        event.preventDefault();
        closeRef.current?.focus();
      }
      return;
    }

    if (event.target !== inputRef.current || results.length === 0) return;

    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((current) => current < results.length - 1 ? current + 1 : 0);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((current) => current <= 0 ? results.length - 1 : current - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      chooseResult(results[selectedIndex >= 0 ? selectedIndex : 0]);
    }
  }

  const groupedResults = QUICK_SEARCH_GROUPS.map((group) => ({
    ...group,
    items: results
      .map((result, index) => ({ result, index }))
      .filter(({ result }) => result.type === group.type),
  })).filter((group) => group.items.length > 0);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="btn btn-sm shrink-0"
        aria-label="Search catalog"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls="catalog-search-dialog"
        aria-keyshortcuts="/"
        onClick={() => setIsOpen(true)}
      >
        Search <kbd className="mono text-[10px] text-[var(--fg-mute)]">/</kbd>
      </button>

      <div
        hidden={!isOpen}
        className={`fixed inset-0 z-[80] items-start justify-center overflow-y-auto bg-black/55 p-4 pt-[min(12vh,6rem)] ${
          isOpen ? "flex" : "hidden"
        }`}
        onClick={(event) => {
          if (event.target === event.currentTarget) closeSearch();
        }}
      >
        <div
          id="catalog-search-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="catalog-search-title"
          className="sheet w-full max-w-xl overflow-hidden border border-[var(--border-strong)] shadow-2xl"
          onKeyDown={onDialogKeyDown}
        >
          <div className="flex items-center justify-between gap-3 border-b border-[var(--border)] px-4 py-3">
            <h2 id="catalog-search-title" className="eyebrow">Search catalog</h2>
            <button
              ref={closeRef}
              type="button"
              className="btn btn-sm"
              onClick={() => closeSearch()}
            >
              Close
            </button>
          </div>
          <div className="p-4">
            <label htmlFor="catalog-search-input" className="sr-only">
              Search models, providers, and harnesses by name or ID
            </label>
            <input
              ref={inputRef}
              id="catalog-search-input"
              type="search"
              role="combobox"
              aria-autocomplete="list"
              aria-haspopup="listbox"
              aria-expanded="true"
              aria-controls="catalog-search-results"
              aria-activedescendant={selectedIndex >= 0 ? `catalog-search-option-${selectedIndex}` : undefined}
              autoComplete="off"
              className="input w-full"
              placeholder="Search models, providers, and harnesses…"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveIndex(-1);
              }}
            />
            <p role="status" aria-live="polite" aria-atomic="true" className="mt-2 text-[12px] text-[var(--fg-mute)]">
              {!query.trim()
                ? "Type a name or ID to search the catalog."
                : results.length === 0
                  ? "No matching catalog entries."
                  : `${results.length} result${results.length === 1 ? "" : "s"}. Use the arrow keys to navigate.`}
            </p>
            <div
              id="catalog-search-results"
              role="listbox"
              aria-label="Catalog search results"
              className="mt-3 max-h-[min(55vh,28rem)] overflow-y-auto"
            >
              {groupedResults.map((group) => (
                <div key={group.type} role="group" aria-label={group.label} className="mb-3 last:mb-0">
                  <h3 className="eyebrow mb-1">{group.label}</h3>
                  <div className="flex flex-col">
                    {group.items.map(({ result, index }) => (
                      <div
                        key={`${result.type}:${result.id}`}
                        id={`catalog-search-option-${index}`}
                        role="option"
                        aria-selected={selectedIndex === index}
                        className={`flex cursor-pointer items-baseline justify-between gap-3 rounded px-2 py-2 text-[13px] ${
                          selectedIndex === index
                            ? "bg-[var(--bg-elev2)] text-[var(--fg)]"
                            : "text-[var(--fg-dim)] hover:bg-[var(--bg-elev2)] hover:text-[var(--fg)]"
                        }`}
                        onPointerMove={() => setActiveIndex(index)}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => chooseResult(result)}
                      >
                        <span className="min-w-0 break-words">{result.name}</span>
                        <span className="mono max-w-[45%] shrink-0 break-all text-right text-[10.5px] text-[var(--fg-mute)]">{result.id}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
