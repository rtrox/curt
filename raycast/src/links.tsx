import { Action, ActionPanel, Alert, Color, confirmAlert, Icon, Keyboard, List, showToast, Toast } from "@raycast/api";
import { useCachedPromise } from "@raycast/utils";
import { useState } from "react";
import { dashboardUrl, deleteLink, Link, listLinks } from "./api";
import { bare } from "./source";

function expiryText(at: number): string {
  const date = new Date(at * 1000);
  return at * 1000 <= Date.now() ? `Expired ${date.toLocaleDateString()}` : `Expires ${date.toLocaleDateString()}`;
}

function accessories(link: Link): List.Item.Accessory[] {
  const out: List.Item.Accessory[] = link.tags.slice(0, 3).map((t) => ({ tag: t }));
  if (link.disabled) out.push({ tag: { value: "Off", color: Color.SecondaryText }, tooltip: "Disabled" });
  if (link.expiresAt !== null) {
    const past = link.expiresAt * 1000 <= Date.now();
    out.push({
      icon: { source: Icon.Clock, tintColor: past ? Color.Red : undefined },
      tooltip: expiryText(link.expiresAt),
    });
  }
  return out;
}

export default function Links() {
  const [search, setSearch] = useState("");
  const { data, isLoading, pagination, mutate, error } = useCachedPromise(
    (q: string) => async (options: { cursor?: string }) => {
      const page = await listLinks(q, options.cursor);
      return { data: page.links, hasMore: page.nextCursor !== null, cursor: page.nextCursor ?? undefined };
    },
    [search],
    {
      keepPreviousData: true,
      onError: (e) => {
        showToast({ style: Toast.Style.Failure, title: "Could not load links", message: e.message });
      },
    },
  );

  async function remove(link: Link) {
    const ok = await confirmAlert({
      title: `Delete ${bare(link.shortUrl)}?`,
      message: "It will stop working. This cannot be undone, and someone else may then use the slug.",
      primaryAction: { title: "Delete", style: Alert.ActionStyle.Destructive },
    });
    if (!ok) return;
    const toast = await showToast({ style: Toast.Style.Animated, title: "Deleting…" });
    try {
      const done = await mutate(deleteLink(link.id), {
        optimisticUpdate: (links) => links?.filter((l) => l.id !== link.id),
      });
      toast.style = Toast.Style.Success;
      toast.title = `Deleted ${bare(link.shortUrl)}`;
      if (!done) toast.message = "It may keep working for up to an hour while the server retries.";
    } catch (e) {
      toast.style = Toast.Style.Failure;
      toast.title = "Could not delete the link";
      toast.message = e instanceof Error ? e.message : String(e);
    }
  }

  return (
    <List
      isLoading={isLoading}
      pagination={pagination}
      filtering={false}
      throttle
      onSearchTextChange={setSearch}
      searchBarPlaceholder="Search slugs, destinations and tags"
    >
      {error && !data?.length ? (
        <List.EmptyView icon={Icon.Warning} title="Could not load links" description={error.message} />
      ) : (
        <List.EmptyView icon={Icon.Link} title={search ? "No matching links" : "No links yet"} />
      )}
      {(data ?? []).map((link) => (
        <List.Item
          key={link.id}
          icon={link.disabled ? Icon.EyeDisabled : Icon.Link}
          title={bare(link.shortUrl)}
          subtitle={link.destination}
          keywords={link.tags}
          accessories={accessories(link)}
          actions={
            <ActionPanel>
              <ActionPanel.Section>
                <Action.CopyToClipboard title="Copy Short Link" content={link.shortUrl} />
                <Action.Paste title="Paste Short Link" content={link.shortUrl} />
                <Action.OpenInBrowser title="Open Destination" url={link.destination} />
              </ActionPanel.Section>
              <ActionPanel.Section>
                <Action.OpenInBrowser
                  title="Open in Dashboard"
                  icon={Icon.BarChart}
                  url={dashboardUrl(`/links/${encodeURIComponent(link.id)}`)}
                  shortcut={Keyboard.Shortcut.Common.Open}
                />
                <Action.CopyToClipboard
                  title="Copy Destination"
                  content={link.destination}
                  shortcut={Keyboard.Shortcut.Common.Copy}
                />
              </ActionPanel.Section>
              <ActionPanel.Section>
                <Action
                  title="Delete Link"
                  icon={Icon.Trash}
                  style={Action.Style.Destructive}
                  shortcut={Keyboard.Shortcut.Common.Remove}
                  onAction={() => remove(link)}
                />
              </ActionPanel.Section>
            </ActionPanel>
          }
        />
      ))}
    </List>
  );
}
