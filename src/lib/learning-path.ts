import { LEARNING_PATH_GROUPS } from "@/lib/site";

export { LEARNING_PATH_GROUPS };

const orderByFile = new Map<string, number>();

LEARNING_PATH_GROUPS.forEach((group, groupIndex) => {
  group.files.forEach((file, fileIndex) => {
    orderByFile.set(file, groupIndex * 100 + fileIndex + 1);
  });
});

export function learningOrder(file: string): number {
  return orderByFile.get(file) ?? Number.MAX_SAFE_INTEGER;
}

export function learningStep(file: string): number {
  const position = Array.from(orderByFile.keys()).indexOf(file);
  return position >= 0 ? position + 1 : 0;
}

export const TOTAL_GUIDES = orderByFile.size;
