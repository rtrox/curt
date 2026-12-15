import { Action, ActionPanel, Clipboard, Form, Icon, Keyboard, showHUD, showToast, Toast } from "@raycast/api";
import { useCachedPromise, usePromise } from "@raycast/utils";
import { useEffect, useState } from "react";
import { checkSlug, createLink, CurtError, dashboardUrl, listDomains, listTags } from "./api";
import { loadSettings, openSettings, unknownDomainMessage } from "./prefs";
import { asUrl, bare, findUrl } from "./source";

const EXPIRY: { value: string; title: string; seconds?: number }[] = [
  { value: "never", title: "Never" },
  { value: "1h", title: "In 1 hour", seconds: 3600 },
  { value: "1d", title: "In 1 day", seconds: 86_400 },
  { value: "7d", title: "In 7 days", seconds: 7 * 86_400 },
  { value: "30d", title: "In 30 days", seconds: 30 * 86_400 },
  { value: "90d", title: "In 90 days", seconds: 90 * 86_400 },
  { value: "date", title: "On a date…" },
];

// Mirrors isValidCustomSlug in packages/shared/src/slug.ts.
const SLUG = /^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$/;
const TAG = /^[\p{L}\p{N}][\p{L}\p{N} _-]*$/u;

function parseTags(text: string): string[] {
  return [
    ...new Set(
      text
        .split(",")
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

function tagProblem(text: string): string | undefined {
  const tags = parseTags(text);
  if (tags.length > 20) return "At most 20 tags.";
  const bad = tags.find((t) => t.length > 32 || !TAG.test(t));
  return bad
    ? `"${bad}" is not a valid tag: letters, digits, spaces, hyphens and underscores, up to 32 characters.`
    : undefined;
}

export default function Shorten() {
  const [destination, setDestination] = useState("");
  const [destinationError, setDestinationError] = useState<string>();
  const [domain, setDomain] = useState<string>();
  const [slug, setSlug] = useState("");
  const [slugError, setSlugError] = useState<string>();
  const [tags, setTags] = useState("");
  const [tagsError, setTagsError] = useState<string>();
  const [expiry, setExpiry] = useState("never");
  const [date, setDate] = useState<Date | null>(null);
  const [dateError, setDateError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  const domains = useCachedPromise(listDomains, [], {
    onError: (e) => {
      showToast({ style: Toast.Style.Failure, title: "Could not load domains", message: e.message });
    },
  });
  const settings = usePromise(loadSettings);
  const knownTags = useCachedPromise(listTags, [], { onError: () => undefined });
  // Not cached: an old clipboard URL must not reappear.
  const prefill = usePromise(findUrl);

  useEffect(() => {
    if (prefill.data && !destination) setDestination(prefill.data);
  }, [prefill.data]);

  // The domain list and settings arrive after the first render; pick the preferred domain once both have.
  useEffect(() => {
    const list = domains.data;
    if (!list?.length || !settings.data || (domain && list.includes(domain))) return;
    const defaultDomain = settings.data.defaultDomain;
    if (defaultDomain && list.includes(defaultDomain)) {
      setDomain(defaultDomain);
      return;
    }
    setDomain(list[0]);
    if (defaultDomain) {
      unknownDomainMessage(defaultDomain).then((message) =>
        showToast({
          style: Toast.Style.Failure,
          title: "Default short domain not found",
          message,
          primaryAction: { title: "Open Settings", onAction: () => openSettings() },
        }),
      );
    }
  }, [domains.data, settings.data]);

  // Ask the server whether the slug is free, a moment after typing stops.
  useEffect(() => {
    const s = slug.trim().toLowerCase();
    if (!s || !SLUG.test(s)) {
      setSlugError(
        s ? "Use letters, digits, hyphens and underscores, starting and ending with a letter or digit." : undefined,
      );
      return;
    }
    setSlugError(undefined);
    const abort = new AbortController();
    const timer = setTimeout(() => {
      checkSlug(s, domain, abort.signal)
        .then((r) => {
          if (abort.signal.aborted) return;
          if (r.reason === "taken") setSlugError(`Already in use${domain ? ` on ${domain}` : ""}.`);
          else if (r.reason === "reserved") setSlugError("That slug is reserved.");
          else if (r.reason === "invalid") setSlugError("Not a valid slug.");
        })
        .catch(() => undefined); // Checked again on submit.
    }, 350);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [slug, domain]);

  function expiresAt(): number | null | undefined {
    if (expiry === "date") {
      if (!date) return undefined;
      // Through the end of the chosen day, local time, as the CLI does.
      const end = new Date(date);
      end.setHours(23, 59, 59, 0);
      return Math.floor(end.getTime() / 1000);
    }
    const seconds = EXPIRY.find((e) => e.value === expiry)?.seconds;
    return seconds ? Math.floor(Date.now() / 1000) + seconds : null;
  }

  async function submit() {
    const url = asUrl(destination);
    if (!url) return setDestinationError("Enter a URL that starts with http:// or https://.");
    if (slugError || tagsError) return;
    const at = expiresAt();
    if (at === undefined) return setDateError("Choose a date.");
    if (at !== null && at <= Date.now() / 1000) return setDateError("Choose a date in the future.");

    setSubmitting(true);
    const toast = await showToast({ style: Toast.Style.Animated, title: "Shortening…" });
    try {
      const tagList = parseTags(tags);
      const link = await createLink({
        destination: url,
        domain,
        ...(slug.trim() ? { slug: slug.trim().toLowerCase() } : {}),
        ...(tagList.length ? { tags: tagList } : {}),
        ...(at !== null ? { expiresAt: at } : {}),
      });
      await Clipboard.copy(link.shortUrl);
      if (link.syncPending) {
        toast.style = Toast.Style.Success;
        toast.title = `Copied ${bare(link.shortUrl)}`;
        toast.message = "Saved, but it may take up to an hour to start working.";
      } else {
        await showHUD(`Copied ${bare(link.shortUrl)}`);
      }
    } catch (e) {
      const err = e instanceof CurtError ? e : new CurtError(String(e));
      toast.style = Toast.Style.Failure;
      toast.title = "Could not shorten the URL";
      toast.message = err.message;
      if (["slug_taken", "invalid_slug", "reserved_slug"].includes(err.code)) setSlugError(err.message);
      if (["invalid_url", "bad_scheme", "has_credentials", "own_domain", "too_long"].includes(err.code))
        setDestinationError(err.message);
      if (err.code === "expiry_in_past") setDateError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  const dashboard = safeDashboard();
  const tagHint = knownTags.data?.length
    ? `Comma-separated. Yours: ${knownTags.data.slice(0, 15).join(", ")}`
    : "Comma-separated, such as work, wiki";

  return (
    <Form
      isLoading={submitting || domains.isLoading || settings.isLoading || prefill.isLoading}
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Shorten and Copy" icon={Icon.Link} onSubmit={submit} />
          <Action title="Open Settings" icon={Icon.Gear} onAction={() => openSettings()} />
          {dashboard && (
            <Action.OpenInBrowser title="Open Dashboard" url={dashboard} shortcut={Keyboard.Shortcut.Common.Open} />
          )}
        </ActionPanel>
      }
    >
      <Form.TextField
        id="destination"
        title="URL"
        placeholder="https://example.com/a/long/page"
        value={destination}
        error={destinationError}
        onChange={(v) => {
          setDestination(v);
          setDestinationError(undefined);
        }}
        onBlur={() => {
          if (destination.trim() && !asUrl(destination))
            setDestinationError("Enter a URL that starts with http:// or https://.");
        }}
        autoFocus
      />
      <Form.Dropdown id="domain" title="Domain" value={domain ?? ""} onChange={setDomain} isLoading={domains.isLoading}>
        {(domains.data ?? (domain ? [domain] : [])).map((d) => (
          <Form.Dropdown.Item key={d} value={d} title={d} />
        ))}
      </Form.Dropdown>
      <Form.TextField
        id="slug"
        title="Slug"
        placeholder="random"
        info="Leave empty for a random slug."
        value={slug}
        error={slugError}
        onChange={setSlug}
      />
      <Form.Separator />
      <Form.TextField
        id="tags"
        title="Tags"
        placeholder="work, wiki"
        info={tagHint}
        value={tags}
        error={tagsError}
        onChange={(v) => {
          setTags(v);
          setTagsError(tagProblem(v));
        }}
      />
      <Form.Dropdown
        id="expiry"
        title="Expires"
        value={expiry}
        onChange={(v) => {
          setExpiry(v);
          setDateError(undefined);
        }}
      >
        {EXPIRY.map((e) => (
          <Form.Dropdown.Item key={e.value} value={e.value} title={e.title} />
        ))}
      </Form.Dropdown>
      {expiry === "date" && (
        <Form.DatePicker
          id="date"
          title="Expiry Date"
          info="The link works through the end of this day, local time."
          type={Form.DatePicker.Type.Date}
          value={date}
          error={dateError}
          onChange={(d) => {
            setDate(d);
            setDateError(undefined);
          }}
        />
      )}
    </Form>
  );
}

function safeDashboard(): string | undefined {
  try {
    return dashboardUrl();
  } catch {
    return undefined;
  }
}
