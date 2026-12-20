import React from "react";

import logoUrl from "../../../../assets/openpets-logo.webp";
import { SettingRow, SettingsGroup } from "../shell/page-kit.js";

/** Branding, privacy, and mandatory MIT attribution section inside Settings > General. */
export function SettingsAboutSection({
  version,
  portableActive = false,
}: {
  readonly version?: string;
  readonly portableActive?: boolean;
}) {
  const appVersionLabel = version ? `v${version}` : "v0.2.0";
  const modeLabel = portableActive ? " · Modo portable" : "";

  return (
    <SettingsGroup
      title="Acerca de Chibi Desk"
      description="Compañero de escritorio con IA local y Guardián del PC para Windows 11."
    >
      <SettingRow
        label="Chibi Desk"
        description={`Versión ${appVersionLabel} (núcleo OpenPets 5.0.0)${modeLabel} · Creado por Jeanpool Figueroa (Chibi Games)`}
        control={(
          <img
            src={logoUrl}
            alt="Chibi Desk"
            width={40}
            height={40}
            style={{ borderRadius: 10, display: "block" }}
          />
        )}
      />
      <SettingRow
        label="Privacidad y red local"
        description="Telemetría, anuncios remotos y actualizaciones automáticas de OpenPets desactivados por defecto. Tu IA corre en local (Ollama, Strata o tu propio servidor)."
        control={<span className="cc-meta">Local-first</span>}
      />
      <SettingRow
        label="Licencia y atribución (MIT)"
        description="Basado en OpenPets (https://github.com/OpenPetsHQ/openpets), creado por alvinunreal bajo licencia MIT. Se conserva el archivo LICENSE original."
        control={<span className="cc-meta">MIT</span>}
      />
    </SettingsGroup>
  );
}
