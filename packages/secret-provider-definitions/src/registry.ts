import { makeSecretProviderDefinitionRegistry } from "@cocode/secret-provider-core/shared/definition";
import * as OnePassword from "@cocode/secret-provider-onepassword/shared/definition";

export const builtInSecretProviderDefinitions = makeSecretProviderDefinitionRegistry([
  OnePassword.definition,
]);
