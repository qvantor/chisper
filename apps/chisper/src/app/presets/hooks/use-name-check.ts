import { useQuery } from '@tanstack/react-query';
import { nameKey, presetNameSchema } from '@chisper/preset-schema';
import { useAccountKey } from '../../account/hooks/use-signed-in';
import { isNameAvailable } from '../services';
import { useDebounced } from './use-debounced';

const NAME_CHECK_DEBOUNCE_MS = 300;

// a name typed for a preset: whether it is one, its key (names are unique whatever their case), the key the typing
// stopped at (the one asked about)
export interface TypedName {
  valid: boolean;
  key: string;
  debouncedKey: string;
}

export const useTypedName = (name: string): TypedName => {
  const key = nameKey(name);
  return {
    valid: presetNameSchema.safeParse(name).success,
    key,
    debouncedKey: useDebounced(key, NAME_CHECK_DEBOUNCE_MS),
  };
};

// whether a name typed is free for a preset, public or a private one of the account (`isPrivate`), as the server tells
// it once the typing stopped at it (`enabled`: asked); undefined: not known of the name as it is now. Names are checked
// while typing so that a save never spends its captcha on a taken one. `except`: the preset of the account renamed or
// made public (its own name is free for it). Signed in, a public name differs from the private presets of the account
// too: its answer is of the account
export const useNameAvailable = (
  { key, debouncedKey }: TypedName,
  isPrivate: boolean,
  enabled: boolean,
  except?: string
) => {
  const settled = debouncedKey === key;
  const account = useAccountKey();
  const { data } = useQuery({
    queryKey: ['presets', 'name-available', debouncedKey, isPrivate, except ?? null, account],
    queryFn: () => isNameAvailable(debouncedKey, isPrivate, except),
    enabled: enabled && settled,
    staleTime: 10 * 1000,
  });
  return settled ? data?.available : undefined;
};
