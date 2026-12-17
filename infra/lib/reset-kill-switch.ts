/**
 * Reset of the kill switch (Requirement 14.8).
 *
 * Restores the original reserved concurrency of every application function
 * (deletes the setting for unreserved functions) and re-enables the CloudFront
 * distribution, through the same APIs the kill switch used. A plain
 * `cdk deploy` would not do this, because CloudFormation sees no change in its
 * template and does not revert the values set outside of it.
 */
import {
  GetDistributionConfigCommand,
  ListDistributionsCommand,
  UpdateDistributionCommand,
  type CloudFrontClient,
} from '@aws-sdk/client-cloudfront';
import {
  DeleteFunctionConcurrencyCommand,
  PutFunctionConcurrencyCommand,
  type LambdaClient,
} from '@aws-sdk/client-lambda';

export interface ResetDeps {
  readonly lambda: Pick<LambdaClient, 'send'>;
  readonly cloudfront: Pick<CloudFrontClient, 'send'>;
  /** Functions to restore with their original reserved concurrency (undefined = unreserved). */
  readonly functions: readonly { name: string; reservedConcurrency?: number }[];
  /** Distribution id; when absent it is found by its comment. */
  readonly distributionId?: string;
  /** Distribution comment (`cfn-<app>-site`) used to find the id. */
  readonly distributionComment: string;
  readonly log?: (line: string) => void;
}

export interface ResetResult {
  readonly restoredFunctions: string[];
  readonly distributionId: string;
  /** False when the distribution was already enabled. */
  readonly distributionUpdated: boolean;
}

/**
 * Finds the id of the distribution whose comment matches, paging through the list.
 * @param cloudfront CloudFront client (only `send` is used).
 * @param comment Distribution comment to match exactly.
 * @returns The id of the single matching distribution.
 */
export async function findDistributionId(cloudfront: Pick<CloudFrontClient, 'send'>, comment: string): Promise<string> {
  const matches: string[] = [];
  let marker: string | undefined;
  do {
    const page = await cloudfront.send(new ListDistributionsCommand({ Marker: marker }));
    const list = page.DistributionList;
    for (const d of list?.Items ?? []) if (d.Comment === comment && d.Id) matches.push(d.Id);
    marker = list?.IsTruncated ? list.NextMarker : undefined;
  } while (marker);
  if (matches.length !== 1) {
    throw new Error(
      matches.length === 0
        ? `No CloudFront distribution with comment "${comment}"`
        : `Several CloudFront distributions with comment "${comment}": ${matches.join(', ')}; pass --distribution-id`,
    );
  }
  return matches[0]!;
}

/**
 * Sets `Enabled` on the distribution if it differs; returns whether an update was made.
 * @param cloudfront CloudFront client (only `send` is used).
 * @param distributionId Id of the distribution to update.
 * @param enabled Desired value of the distribution's `Enabled` flag.
 * @returns True if the distribution was updated, false if it already had the requested value.
 */
export async function setDistributionEnabled(
  cloudfront: Pick<CloudFrontClient, 'send'>,
  distributionId: string,
  enabled: boolean,
): Promise<boolean> {
  const current = await cloudfront.send(new GetDistributionConfigCommand({ Id: distributionId }));
  const config = current.DistributionConfig;
  if (!config) throw new Error(`Distribution ${distributionId} has no configuration`);
  if (config.Enabled === enabled) return false;
  await cloudfront.send(
    new UpdateDistributionCommand({
      Id: distributionId,
      IfMatch: current.ETag,
      DistributionConfig: { ...config, Enabled: enabled },
    }),
  );
  return true;
}

/**
 * Restores the reserved concurrency of the application functions and re-enables the distribution.
 * @param deps Lambda and CloudFront clients, the functions to restore, the distribution and an optional logger.
 * @returns The restored function names, the distribution id and whether the distribution was updated.
 */
export async function resetKillSwitch(deps: ResetDeps): Promise<ResetResult> {
  const log = deps.log ?? (() => undefined);
  const restoredFunctions: string[] = [];
  for (const fn of deps.functions) {
    if (fn.reservedConcurrency === undefined) {
      await deps.lambda.send(new DeleteFunctionConcurrencyCommand({ FunctionName: fn.name }));
      log(`${fn.name}: reserved concurrency removed (unreserved)`);
    } else {
      await deps.lambda.send(
        new PutFunctionConcurrencyCommand({
          FunctionName: fn.name,
          ReservedConcurrentExecutions: fn.reservedConcurrency,
        }),
      );
      log(`${fn.name}: reserved concurrency set to ${fn.reservedConcurrency}`);
    }
    restoredFunctions.push(fn.name);
  }

  const distributionId = deps.distributionId ?? (await findDistributionId(deps.cloudfront, deps.distributionComment));
  const distributionUpdated = await setDistributionEnabled(deps.cloudfront, distributionId, true);
  log(
    distributionUpdated
      ? `${distributionId}: distribution enabled (propagation takes a few minutes)`
      : `${distributionId}: distribution already enabled`,
  );
  return { restoredFunctions, distributionId, distributionUpdated };
}
