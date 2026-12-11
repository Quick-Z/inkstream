/**
 * 墨川的 ESLint 配置：只开「几乎一定是 bug」的规则（未定义变量、重复键、不可达代码……），
 * 不管代码风格，避免为了过检查去改动现有逻辑。
 */
import js from "@eslint/js";
import globals from "globals";

const errorsOnly = {
  ...js.configs.recommended.rules,
  // 下面这些属于整洁度而不是 bug，现有代码里有意这么写的地方不少，只提示不拦
  "no-unused-vars": ["warn", { args: "none", caughtErrors: "none", varsIgnorePattern: "^_", ignoreRestSiblings: true }],
  "no-empty": ["warn", { allowEmptyCatch: true }],
  "no-useless-escape": "off",
  "no-control-regex": "off",
  "no-misleading-character-class": "warn",
  "no-cond-assign": ["error", "except-parens"],
  "no-prototype-builtins": "off",
  "no-async-promise-executor": "warn",
  "no-inner-declarations": "off",
  "no-unreachable": "error",
  "no-dupe-keys": "error",
  "no-undef": "error",
  // 文案里有意用了全角空格（U+3000）做排版，只查代码里的怪空白
  "no-irregular-whitespace": ["error", { skipStrings: true, skipTemplates: true, skipComments: true }]
};

export default [
  {
    ignores: ["node_modules/", "app/vendor/", "store/build/", "store/assets/", "notes/", "publish/", "_metadata/"]
  },
  {
    // 扩展页、后台 service worker、shared 模块：ES module
    files: ["app/**/*.js", "shared/**/*.js", "background.js"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
      globals: { ...globals.browser, ...globals.webextensions, ...globals.serviceworker, markdownit: "readonly" }
    },
    rules: errorsOnly
  },
  {
    // 内容脚本：普通脚本（manifest content_scripts / executeScript files 注入），不是 module
    files: ["content/**/*.js"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "script",
      globals: { ...globals.browser, ...globals.webextensions }
    },
    rules: errorsOnly
  },
  {
    // 墨川连接器：装在用户电脑上的 Node 小程序（不进扩展包）
    files: ["connector/**/*.mjs"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
      globals: { ...globals.node }
    },
    rules: errorsOnly
  },
  {
    files: ["test/**/*.js", "eslint.config.js"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
      // 测试里用 jsdom 把 document / localStorage 挂到了全局
      globals: { ...globals.node, document: "readonly", localStorage: "readonly" }
    },
    rules: errorsOnly
  }
];
