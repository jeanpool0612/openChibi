import React from "react";
import {
  IconBrandGithub,
  IconBug,
  IconBulb,
  IconExternalLink,
  IconFolder,
  IconShieldLock,
} from "@tabler/icons-react";

import { CHIBI_GITHUB_ISSUES_URL } from "../../../shared/openpets-legacy-features.js";
import { Button } from "../components/ui/Button.js";
import { controlCenterApi } from "../control-center-api.js";
import { PageHeader, SettingRow, SettingsGroup } from "../shell/page-kit.js";

/**
 * Chibi Desk local feedback & support screen.
 * Opens the project's GitHub Issues in the user's browser and never sends
 * feedback, diagnostics, or device IDs to OpenPets servers.
 */
export function ChibiFeedbackView() {
  const api = controlCenterApi();

  return (
    <div className="cc-page cc-feedback-page">
      <PageHeader
        title="Comentarios y soporte"
        description="¿Has encontrado un fallo o tienes una idea para Chibi Desk? Cuéntamelo en GitHub Issues."
        art="feedback"
        actions={(
          <Button
            variant="primary"
            icon={<IconBrandGithub size={16} />}
            onClick={() => void api.openChibiIssues("issues")}
          >
            Abrir GitHub Issues
          </Button>
        )}
      />

      <div className="cc-stack">
        <SettingsGroup
          title="Reportar un problema o sugerir una idea"
          description={`Repositorio oficial: ${CHIBI_GITHUB_ISSUES_URL}`}
        >
          <SettingRow
            icon={<IconBug />}
            label="Reportar un error"
            description="Abre un informe de fallo en GitHub para describir qué ocurrió, en qué pantalla y cómo reproducirlo."
            control={(
              <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4 }}>
                <Button
                  variant="secondary"
                  size="compact"
                  icon={<IconExternalLink size={15} />}
                  onClick={() => void api.openChibiIssues("bug")}
                >
                  Reportar error
                </Button>
                <span className="cc-meta" style={{ fontSize: 11.5 }}>Necesitas una cuenta de GitHub (es gratis)</span>
              </div>
            )}
          />
          <SettingRow
            icon={<IconBulb />}
            label="Sugerir una idea o mejora"
            description="Propón nuevas funciones, animaciones de Chibi o mejoras para el Guardián del PC y el Asistente."
            control={(
              <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4 }}>
                <Button
                  variant="secondary"
                  size="compact"
                  icon={<IconExternalLink size={15} />}
                  onClick={() => void api.openChibiIssues("feature")}
                >
                  Sugerir idea
                </Button>
                <span className="cc-meta" style={{ fontSize: 11.5 }}>Necesitas una cuenta de GitHub (es gratis)</span>
              </div>
            )}
          />
          <SettingRow
            icon={<IconBrandGithub />}
            label="Ver todas las incidencias"
            description="Consulta problemas ya reportados, soluciones y avances de próximas versiones de Chibi Desk."
            control={(
              <Button
                variant="secondary"
                size="compact"
                icon={<IconExternalLink size={15} />}
                onClick={() => void api.openChibiIssues("issues")}
              >
                Ver Issues
              </Button>
            )}
          />
          <SettingRow
            icon={<IconFolder />}
            label="Abrir carpeta de registros (logs)"
            description="Si reportas un error, puedes revisar o adjuntar manualmente el archivo de registro local de Chibi Desk."
            control={(
              <Button
                variant="secondary"
                size="compact"
                onClick={() => void api.openLogsFolder()}
              >
                Abrir logs
              </Button>
            )}
          />
        </SettingsGroup>

        <SettingsGroup title="Privacidad">
          <SettingRow
            icon={<IconShieldLock />}
            label="Sin envío a servidores de OpenPets"
            description="Chibi Desk no envía comentarios, diagnósticos ni identificadores de dispositivo a servidores de OpenPets. Solo se abre tu navegador en GitHub cuando tú pulsas un botón."
            control={<span className="cc-meta">100 % local</span>}
          />
        </SettingsGroup>
      </div>
    </div>
  );
}
