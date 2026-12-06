// 公開オプションの型とデフォルト値。
import type { Provider } from '../core/schema';
import type { ThemeMode } from '../view/theme';

/** カーソル位置の通知。line / column は 1 始まり */
export interface CursorInfo { line: number; column: number; lineCount: number }

export interface SqlEditorOptions {
  /** 初期の内容 */
  value?: string;
  /** テーブル・カラム名の取得元(非同期)。なければスキーマ補完は無効 */
  provider?: Provider;
  /**
   * 文に FROM で書かれていなくても、常に補完の対象にするテーブル名(Edit 画面で入力したテーブル)。
   * このテーブルのカラムが、テーブル名の修飾なしで補完される。存在しない名前・空文字なら何もしない。
   */
  implicitTable?: string;
  /** 空白(半角=点・タブ=矢印・全角=赤枠)を表示する。既定 true */
  showWhitespace?: boolean;
  /** タブ幅(桁数)。既定 4 */
  tabSize?: number;
  /** Tab キーで入れるもの。'tab' = タブ文字、数値 = そのぶんの半角スペース。既定 'tab' */
  indent?: 'tab' | number;
  /** IME で確定した全角英数記号(ＳＥＬＥＣＴ、（ など)を半角にする。既定 true */
  fullToHalf?: boolean;
  /** 'auto' は <html data-theme> または OS の設定に従う。既定 'auto' */
  theme?: ThemeMode;
  /** 内容が変わったとき(入力が止まって約150ms後。setValue では呼ばれない) */
  onChange?: (value: string) => void;
  /** カーソル位置・行数が変わったとき */
  onCursorChange?: (info: CursorInfo) => void;
}

export const DEFAULT_OPTIONS = {
  showWhitespace: true,
  tabSize: 4,
  indent: 'tab' as 'tab' | number,
  fullToHalf: true,
  theme: 'auto' as ThemeMode,
};
