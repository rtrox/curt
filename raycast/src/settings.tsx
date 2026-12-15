import {
  Action,
  ActionPanel,
  Form,
  Icon,
  openExtensionPreferences,
  popToRoot,
  showHUD,
  showToast,
  Toast,
} from "@raycast/api";
import { useCachedPromise, usePromise } from "@raycast/utils";
import { useEffect, useState } from "react";
import { listDomains } from "./api";
import { loadSettings, saveSettings, Settings as Values } from "./prefs";

const SERVER_FIRST = "";

export default function Settings() {
  const saved = usePromise(loadSettings);
  const domains = useCachedPromise(listDomains, [], {
    onError: (e) => {
      showToast({ style: Toast.Style.Failure, title: "Could not load domains", message: e.message });
    },
  });
  const [values, setValues] = useState<Values>();

  useEffect(() => {
    if (saved.data && !values) setValues(saved.data);
  }, [saved.data]);

  const list = domains.data ?? [];
  const chosen = values?.defaultDomain ?? SERVER_FIRST;
  // Keep a saved domain the server no longer has visible, so it is not silently replaced.
  const missing = chosen !== SERVER_FIRST && !domains.isLoading && !list.includes(chosen);

  async function submit() {
    if (!values) return;
    await saveSettings(values);
    await showHUD("curt settings saved");
    await popToRoot();
  }

  return (
    <Form
      isLoading={saved.isLoading || domains.isLoading}
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Save Settings" icon={Icon.Check} onSubmit={submit} />
          <Action title="Change Address or Token" icon={Icon.Key} onAction={openExtensionPreferences} />
        </ActionPanel>
      }
    >
      {values && (
        <>
          <Form.Dropdown
            id="defaultDomain"
            title="Default Short Domain"
            info="Quick Shorten uses it, and Shorten URL preselects it."
            value={chosen}
            error={missing ? "This server no longer has this domain." : undefined}
            onChange={(v) => setValues({ ...values, defaultDomain: v })}
          >
            <Form.Dropdown.Item
              value={SERVER_FIRST}
              title={list[0] ? `Server's first (${list[0]})` : "Server's first"}
              icon={Icon.Globe}
            />
            {missing && (
              <Form.Dropdown.Item value={chosen} title={`${chosen} (not on this server)`} icon={Icon.Warning} />
            )}
            {list.map((d) => (
              <Form.Dropdown.Item key={d} value={d} title={d} />
            ))}
          </Form.Dropdown>
          <Form.Dropdown
            id="afterShorten"
            title="Quick Shorten Result"
            info="What Quick Shorten does with the short link."
            value={values.afterShorten}
            onChange={(v) => setValues({ ...values, afterShorten: v === "paste" ? "paste" : "copy" })}
          >
            <Form.Dropdown.Item value="copy" title="Copy to Clipboard" icon={Icon.Clipboard} />
            <Form.Dropdown.Item value="paste" title="Paste into Frontmost App" icon={Icon.Text} />
          </Form.Dropdown>
          <Form.Description text="The dashboard address and API token are in Raycast's settings, under Extensions." />
        </>
      )}
    </Form>
  );
}
