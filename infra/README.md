## Custom domain and certificate

`config/site.json` must contain `siteDomain` (synthesis fails with an error naming it otherwise). `hostedZoneName` is optional.

The stacks are `CertificateStack` (us-east-1, holds only the ACM certificate) and `AppStack` (eu-central-2), linked with `crossRegionReferences`, plus `BudgetStack` (us-east-1, see Budget and kill switch).

### With `hostedZoneName` set

The hosted zone is looked up, so `CDK_DEFAULT_ACCOUNT` must be set and credentials available at synthesis. The certificate validation record and the A and AAAA alias records for `siteDomain` are created in that zone. No manual step is needed.

### Without `hostedZoneName`

1. Run `cdk deploy`. `CertificateStack` waits in `CREATE_IN_PROGRESS` until the certificate is validated.
2. In the ACM console (us-east-1), open the certificate for `siteDomain` and copy its DNS validation CNAME name and value.
3. Create that CNAME record at your DNS provider. The stack then continues and deploys `AppStack`.
4. Read the `DistributionDomainName` output of `AppStack` (also described in `DnsInstructions`).
5. Create a CNAME (or alias) record for `siteDomain` pointing to that CloudFront domain name.

## Budget and kill switch

`BudgetStack` (`stk-<app>-budget`, us-east-1, because `AWS::Budgets::Budget` is not available in eu-central-2) creates the AWS budget `bgt-<app>-cap` (monthly, `budgetCapUsd` from `config/site.json`, USD 50 by default), filtered on the cost allocation tag `Application=<appShortName>`. It depends on `AppStack`, which holds the SNS topic and the kill switch, so deploy everything with `cdk deploy --all`. The budget notifies as follows:

- at 80 percent of actual cost, AWS Budgets emails `tenantEmail`;
- at 100 percent of actual cost, AWS Budgets publishes to the SNS topic `sns-<app>-budget-alert`, which invokes the Lambda `lam-<app>-kill-switch`. The kill switch sets the reserved concurrency of every application function (`create-submission`, `complete-submission`, `scan-submission`, `delete-submission`) to 0, disables the CloudFront distribution, and emails the Tenant. The site then accepts no submissions and runs no scans.

### Manual step after the first deployment: activate the cost allocation tag

The budget only sees costs carrying an activated cost allocation tag. After the first `cdk deploy`:

1. Open the AWS Billing and Cost Management console, then **Cost allocation tags**.
2. Under **User-defined cost allocation tags**, select `Application` and choose **Activate**. The tag appears in the list only after AWS has seen it on a deployed resource, which can take up to 24 hours.
3. Activation itself can take up to 24 hours to apply.

Until the tag is active, the budget reports no cost and the kill switch cannot fire. During that period only the application-level guards protect you: the AI spend cap (`aiSpendCapUsd`), the API throttle, and the upload size limits.

### Limitations

- AWS billing data lags by several hours and AWS Budgets evaluates a few times per day, so actual spending can exceed the cap before the kill switch fires. A hard real-time spending cap does not exist on AWS. The 80 percent email, the AI spend cap, and the throttle reduce the overshoot.
- AWS Budgets has no lifetime period: the cap applies per calendar month. The AI spend cap is the cumulative limit for Bedrock.
- AWS Budgets sends each notification once per threshold and month. After a reset in the same month, the kill switch does not fire again that month while the cost stays above the cap. To keep protection for the rest of the month, raise `budgetCapUsd` above the current spend and redeploy, so the 100 percent threshold lies ahead again.
- While the scan function has concurrency 0, messages on the scan queue are throttled; after 3 receives they move to the dead-letter queue `sqs-<app>-scan-dlq`.
- If the kill switch still fails after Lambda's 2 retries, the failed invocation (the budget notification and the error message, no personal data) goes to `sqs-<app>-kill-switch-failures` and is kept 14 days. Nothing alerts on this queue. If the application keeps running after the budget email, check the queue, fix the cause shown in the record, and run the kill switch again. It ignores its input and every step is idempotent: `aws lambda invoke --region eu-central-2 --function-name lam-<app>-kill-switch --invocation-type Event /dev/null`.

### Reset after the kill switch fired

```bash
npm run reset-kill-switch -w @appart/infra
# if the distribution cannot be found by its comment cfn-<app>-site:
npm run reset-kill-switch -w @appart/infra -- --distribution-id <DistributionId output of AppStack>
```

The command restores the original reserved concurrency (2 for `scan-submission`, unreserved for the others) and re-enables the distribution, using the AWS credentials of your shell. They need `lambda:PutFunctionConcurrency`, `lambda:DeleteFunctionConcurrency`, `cloudfront:ListDistributions`, `cloudfront:GetDistributionConfig`, and `cloudfront:UpdateDistribution`. A plain `cdk deploy` does not undo the kill switch, because CloudFormation sees no change in its template. The distribution takes a few minutes to propagate after it is re-enabled.
