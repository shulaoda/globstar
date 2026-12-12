import type { Theme } from "vitepress";
import DefaultTheme from "vitepress/theme";
import { h } from "vue";
import HeroCode from "./HeroCode.md";
import Playground from "./Playground.vue";
import "./custom.css";

export default {
  extends: DefaultTheme,
  Layout: () =>
    h(DefaultTheme.Layout, null, {
      "home-hero-image": () => h("div", { class: "hero-code vp-doc" }, h(HeroCode)),
    }),
  enhanceApp({ app }) {
    app.component("Playground", Playground);
  },
} satisfies Theme;
