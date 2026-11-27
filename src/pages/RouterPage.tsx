import { useTranslation } from "react-i18next";
import { type IniError, type RouterConfig, type ServerStatus } from "../lib/api";
import RouterEditor from "./RouterEditor";

interface Props {
  router: RouterConfig;
  setRouter: (c: RouterConfig) => void;
  saveRouter: (c: RouterConfig) => Promise<IniError[]>;
  status: ServerStatus;
}

/// Models exposed by the server: which GGUF is reachable, under which
/// alias, with which parameters.
///
/// Everything written in the preset (exposure, aliases, per-model
/// parameters, the `[*]` defaults) is applied to a running server through
/// `GET /models?reload=1` — no restart. The two router-owned command-line
/// flags are edited in the Server tab, which restarts the server itself when
/// they change, so nothing is left here to restart by hand.
export default function RouterPage({ router, setRouter, saveRouter, status }: Props) {
  const { t } = useTranslation();

  return (
    <div className="page">
      <h2>{t("router.pageTitle")}</h2>
      <p className="muted small">{t("router.pageIntro")}</p>

      <RouterEditor
        router={router}
        setRouter={setRouter}
        saveRouter={saveRouter}
        serverPort={status.running ? status.port : null}
      />
    </div>
  );
}
