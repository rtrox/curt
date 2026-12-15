import {
  Clipboard,
  getPreferenceValues,
  LaunchProps,
  openExtensionPreferences,
  showHUD,
  showToast,
  Toast,
} from "@raycast/api";
import { createLink, CurtError, preferredDomain, unknownDomainMessage } from "./api";
import { asUrl, bare, findUrl } from "./source";

export default async function QuickShorten(props: LaunchProps<{ arguments: Arguments.QuickShorten }>) {
  const typed = props.arguments.url?.trim();
  const destination = typed ? asUrl(typed) : await findUrl();
  if (!destination) {
    await showToast({
      style: Toast.Style.Failure,
      title: typed ? "Not a URL" : "No URL found",
      message: typed
        ? "Give a URL that starts with http:// or https://."
        : "Select or copy a URL, or open the page in your browser, then try again.",
    });
    return;
  }

  const domain = preferredDomain();
  const toast = await showToast({ style: Toast.Style.Animated, title: "Shortening…" });
  try {
    const link = await createLink({ destination, domain });
    const { afterShorten } = getPreferenceValues<Preferences.QuickShorten>();
    if (afterShorten === "paste") {
      await Clipboard.paste(link.shortUrl);
    } else {
      await Clipboard.copy(link.shortUrl);
    }
    const note = link.syncPending ? " (may take up to an hour to start working)" : "";
    await showHUD(`${afterShorten === "paste" ? "Pasted" : "Copied"} ${bare(link.shortUrl)}${note}`);
  } catch (e) {
    toast.style = Toast.Style.Failure;
    toast.title = "Could not shorten the URL";
    toast.message = e instanceof Error ? e.message : String(e);
    if (e instanceof CurtError && e.code === "unknown_domain" && domain) {
      toast.message = await unknownDomainMessage(domain);
      toast.primaryAction = { title: "Open Preferences", onAction: () => openExtensionPreferences() };
    }
  }
}
