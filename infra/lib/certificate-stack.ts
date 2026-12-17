import { resourceName } from '@appart/shared';
import {
  CfnOutput,
  Stack,
  Tags,
  type StackProps,
  aws_certificatemanager as acm,
  aws_route53 as route53,
} from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import { CERTIFICATE_REGION, type InfraConfig } from './config.js';

export interface CertificateStackProps extends Omit<StackProps, 'env' | 'stackName' | 'crossRegionReferences'> {
  readonly config: InfraConfig;
  readonly account: string;
}

/**
 * Stack in us-east-1 holding only the DNS-validated Site_Certificate that
 * CloudFront requires there (Requirements 12.2, 12.3). Every other resource
 * lives in the eu-central-2 AppStack.
 */
export class CertificateStack extends Stack {
  readonly certificate: acm.Certificate;

  constructor(scope: Construct, id: string, props: CertificateStackProps) {
    const { site } = props.config;
    super(scope, id, {
      ...props,
      stackName: resourceName('stack', site.appShortName, 'certificate'),
      env: { account: props.account, region: CERTIFICATE_REGION },
      crossRegionReferences: true,
      description: `Site certificate for ${site.siteDomain} (${site.appShortName})`,
    });
    Tags.of(this).add('Application', site.appShortName);

    // A certificate has no name property: certificateName becomes its `Name` tag
    // (Requirement 13.4) and replaces CDK's default construct-path value.
    const certificateName = `crt-${site.appShortName}-site`;
    if (site.hostedZoneName) {
      // Validation records are created in the existing hosted zone (Requirement 12.5).
      const zone = route53.HostedZone.fromLookup(this, 'Zone', { domainName: site.hostedZoneName });
      this.certificate = new acm.Certificate(this, 'SiteCertificate', {
        domainName: site.siteDomain,
        certificateName,
        validation: acm.CertificateValidation.fromDns(zone),
      });
    } else {
      // The stack waits until the Tenant creates the validation CNAME shown in
      // the ACM console (Requirement 12.6, see the README).
      this.certificate = new acm.Certificate(this, 'SiteCertificate', {
        domainName: site.siteDomain,
        certificateName,
        validation: acm.CertificateValidation.fromDns(),
      });
      new CfnOutput(this, 'CertificateValidationInstructions', {
        value:
          `Open ACM in ${CERTIFICATE_REGION}, find the certificate for ${site.siteDomain}, ` +
          'and create the DNS validation CNAME record it shows at your DNS provider.',
      });
    }
    new CfnOutput(this, 'CertificateArn', { value: this.certificate.certificateArn });
  }
}
