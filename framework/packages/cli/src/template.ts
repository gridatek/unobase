/** What the files the CLI generates share: the project's name, number and layout, its ports. */
export type Layout = 'repository' | 'standalone';

export const DOCS = 'https://github.com/gridatek/unobase/blob/main/docs';

/** Everything about the project that its files depend on. */
export interface NewProject {
  /** Folder and Compose name, e.g. `my-shop`. */
  name: string;
  /** For PostgreSQL names (database, accounts, bucket): `my_shop`. */
  id: string;
  /** Its number: ports 10000 + 100 × number + 0…99. */
  number: number;
  /** In the Unobase repository (projects/<name>), or the builder's own. */
  layout: Layout;
}

export const port = (p: NewProject, offset: number) => 10000 + p.number * 100 + offset;
