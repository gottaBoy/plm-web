import { visit } from 'jsonc-parser';

export const MAX_WIKI_PUBLICATION_JSON_LENGTH = 8 * 1024 * 1024 + 64 * 1024;
export const MAX_WIKI_PUBLICATION_JSON_DEPTH = 8;
export const MAX_WIKI_PUBLICATION_JSON_NODES = 4096;

function invalid(): never {
  throw new SyntaxError('Invalid Wiki publication JSON');
}

export function parseWikiPublicationJson(text: string): unknown {
  if (
    typeof text !== 'string' ||
    text.length > MAX_WIKI_PUBLICATION_JSON_LENGTH
  ) {
    invalid();
  }

  const containers: Array<Set<string> | null> = [];
  let nodes = 0;
  const charge = () => {
    if (++nodes > MAX_WIKI_PUBLICATION_JSON_NODES) invalid();
  };
  const begin = (keys: Set<string> | null) => {
    charge();
    if (containers.length >= MAX_WIKI_PUBLICATION_JSON_DEPTH) invalid();
    containers.push(keys);
  };

  try {
    // Throwing stops the library's error recovery and recursive descent.
    visit(
      text,
      {
        onObjectBegin: () => begin(new Set()),
        onObjectProperty: name => {
          charge();
          const keys = containers[containers.length - 1];
          if (!keys || keys.has(name)) invalid();
          keys.add(name);
        },
        onObjectEnd: () => {
          containers.pop();
        },
        onArrayBegin: () => begin(null),
        onArrayEnd: () => {
          containers.pop();
        },
        onLiteralValue: charge,
        onError: invalid,
      },
      {
        disallowComments: true,
        allowTrailingComma: false,
        allowEmptyContent: false,
      },
    );
    return JSON.parse(text) as unknown;
  } catch {
    invalid();
  }
}
