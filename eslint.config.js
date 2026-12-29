"use strict";

module.exports = [
  { ignores: ["js/vendor/"] },
  {
    // The page loads these as plain scripts, not modules
    files: ["js/**/*.js"],
    languageOptions: { sourceType: "script" },
    rules: {
      "no-var": "error",
      "prefer-const": "error",
      "no-const-assign": "error",
    },
  },
];
