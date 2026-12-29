import acceptanceEn from "./acceptance.en";
import acceptanceRu from "./acceptance.ru";
import workEn from "./work.en";
import workRu from "./work.ru";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import commonEn from "./common.en";
import commonRu from "./common.ru";
import workflowEn from "./workflow.en";
import workflowRu from "./workflow.ru";
import remoteEn from "./remote.en";
import remoteRu from "./remote.ru";
import contextEn from "./context.en";
import contextRu from "./context.ru";
import tokensEn from "./tokens.en";
import tokensRu from "./tokens.ru";
import libraryEn from "./library.en";
import libraryRu from "./library.ru";
import foliosEn from "./folios.en";
import foliosRu from "./folios.ru";
import pushEn from "./push.en";
import pushRu from "./push.ru";
export const localeKey = "keryx.hub.locale";
let language = "ru";
try {
  const saved = localStorage.getItem(localeKey);
  if (saved === "ru" || saved === "en") language = saved;
} catch {
  /* Storage may be unavailable; locale fallback remains usable. */
}
void i18n
  .use(initReactI18next)
  .init({
    resources: {
      en: {
        acceptance: acceptanceEn,
        work: workEn,
        common: commonEn,
        workflow: workflowEn,
        context: contextEn,
        remote: remoteEn,
        tokens: tokensEn,
        library: libraryEn,
        folios: foliosEn,
        push: pushEn,
      },
      ru: {
        acceptance: acceptanceRu,
        work: workRu,
        common: commonRu,
        workflow: workflowRu,
        context: contextRu,
        remote: remoteRu,
        tokens: tokensRu,
        library: libraryRu,
        folios: foliosRu,
        push: pushRu,
      },
    },
    lng: language,
    fallbackLng: "ru",
    defaultNS: "common",
    interpolation: { escapeValue: false },
    returnNull: false,
  });
i18n.on("languageChanged", (lang) => {
  document.documentElement.lang = lang;
  try {
    localStorage.setItem(localeKey, lang === "en" ? "en" : "ru");
  } catch {
    /* Language changes still work without storage. */
  }
});
document.documentElement.lang = language;
export default i18n;
