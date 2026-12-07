// 字句解析・補完・検索で共通して使う正規表現の部品。
// 文字列として組み合わせて RegExp を作る(同じパターンを何か所にも書き写さないため)。

/** 識別子に使える文字: 英数字・_・日本語などの非 ASCII(`$` は含まない) */
export const WORD_CHAR = String.raw`[\w\u0080-\uffff]`;

/** 識別子の先頭に使える文字(数字は不可) */
export const WORD_START = String.raw`[A-Za-z_\u0080-\uffff]`;

/** 直前が識別子の一部ではないこと(`a$b$` の `$b$` をドル引用の開きと誤認しないため) */
export const NOT_AFTER_WORD = String.raw`(?<![\w\u0080-\uffff$])`;

/**
 * 行コメント。`--` と `#` の両方(`#` は MySQL 流)。
 * PostgreSQL の JSON 演算子 `#>` / `#>>` はコメントにしない。
 */
export const LINE_COMMENT = String.raw`--.*|#(?!>).*`;

/**
 * 行頭の `REM`(SQL*Plus 流の行コメント)。行頭の空白は許し、REM のあとは空白か行末。行末までがコメント。
 * `^` を使うので、1 行の文字列の先頭(index 0)から読むときだけ一致する(行の途中の REM は、列名などかもしれないので対象外)。
 */
export const REM_COMMENT = String.raw`^[ \t]*[Rr][Ee][Mm](?=\s|$).*`;

/** 複数行コメント。閉じがなければ末尾まで */
export const BLOCK_COMMENT = String.raw`\/\*[\s\S]*?(?:\*\/|$)`;

/** `'...'` の文字列。`''` は引用符のエスケープ。閉じがなければ末尾まで */
export const SINGLE_QUOTED = String.raw`'(?:[^']|'')*'?`;

/** `"..."` または `` `...` `` で囲んだ名前(引用符つき識別子)。閉じがなければ末尾まで */
export const QUOTED_NAME = String.raw`"[^"]*"?|` + '`[^`]*`?';

/** PostgreSQL のドル引用の区切り: `$$` または `$tag$` */
export const DOLLAR_TAG = String.raw`\$(?:${WORD_START}${WORD_CHAR}*)?\$`;
