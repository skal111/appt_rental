import { resourceName } from '@appart/shared';
import { Stack, Tags, type StackProps, aws_budgets as budgets } from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import { CERTIFICATE_REGION, type InfraConfig } from './config.js';

/** Region of the budget: AWS::Budgets::Budget is not available in eu-central-2. */
export const BUDGET_REGION = CERTIFICATE_REGION;

export interface BudgetStackProps extends Omit<StackProps, 'env' | 'stackName'> {
  readonly config: InfraConfig;
  readonly account: string;
  /** ARN of `sns-<app>-budget-alert` in the AppStack; its policy lets Budgets publish. */
  readonly alertTopicArn: string;
}

/**
 * Stack in us-east-1 holding only the monthly AWS budget (Requirements 14.4,
 * 14.5, 14.6). AWS Budgets is a global service; this stack stores no personal
 * data besides the Tenant address that receives the 80 percent warning. The
 * 100 percent notification goes to the SNS topic in eu-central-2, which
 * invokes the kill switch. Deploy it after AppStack, so that the topic policy
 * exists when Budgets validates the subscriber.
 */
export class BudgetStack extends Stack {
  readonly budget: budgets.CfnBudget;

  constructor(scope: Construct, id: string, props: BudgetStackProps) {
    const { site } = props.config;
    const app = site.appShortName;
    super(scope, id, {
      ...props,
      stackName: resourceName('stack', app, 'budget'),
      env: { account: props.account, region: BUDGET_REGION },
      description: `Budget and kill switch trigger (${app})`,
    });
    Tags.of(this).add('Application', app);

    const actualAbove = (threshold: number): budgets.CfnBudget.NotificationProperty => ({
      notificationType: 'ACTUAL',
      comparisonOperator: 'GREATER_THAN',
      threshold,
      thresholdType: 'PERCENTAGE',
    });

    // AWS Budgets has no lifetime period, so the cap applies per month. The
    // tag filter only sees costs once `Application` is activated as a cost
    // allocation tag in the Billing console (see the README).
    this.budget = new budgets.CfnBudget(this, 'Budget', {
      budget: {
        budgetName: resourceName('budget', app, 'cap'),
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: site.budgetCapUsd, unit: 'USD' },
        costFilters: { TagKeyValue: [`user:Application$${app}`] },
      },
      notificationsWithSubscribers: [
        {
          notification: actualAbove(80),
          subscribers: [{ subscriptionType: 'EMAIL', address: site.tenantEmail }],
        },
        {
          notification: actualAbove(100),
          subscribers: [{ subscriptionType: 'SNS', address: props.alertTopicArn }],
        },
      ],
    });
  }
}
