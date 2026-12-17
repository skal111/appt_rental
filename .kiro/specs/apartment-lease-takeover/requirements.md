# Requirements Document

## Introduction

A bilingual (French/English) web application that helps the current tenant of a 3-room, 61 m² apartment near Plainpalais in Geneva find a successor for the lease. The Showcase_Site presents the apartment with text and photos. An Interest_Form lets a Visitor submit interest together with a fixed set of documents required by the real estate agency. After submission, the Document_Scanner uses Amazon Bedrock to check the documents. The Visitor is automatically rejected if the documents obviously fail the income threshold, and the Tenant is informed by email of the reason. The system is deployed in the AWS Zurich region (eu-central-2), with AI inference kept in Switzerland where available and otherwise limited to EU cross-region inference.

Apartment facts: monthly rent CHF 1950, additional charges CHF 150, 3 rooms, 61 m², a cellar (cave), near Plainpalais, Geneva. Photos are grouped by room: living room, kitchen, bathroom, hallway, and bedrooms.

## Glossary

- **Showcase_Site**: The public web application presenting the apartment and hosting the Interest_Form.
- **Interest_Form**: The dynamic form on the Showcase_Site used by a Visitor to submit interest.
- **Visitor**: A person browsing the Showcase_Site.
- **Applicant**: A Visitor who has submitted the Interest_Form.
- **Tenant**: The current leaseholder and owner of the Showcase_Site, who receives all notifications.
- **Agency**: The real estate agency that approves or rejects the Applicant.
- **Required_Document**: One of the four documents in the fixed list: Signed_Application_Form, Payslips (exactly three, most recent), Identity_Document, and Non_Prosecution_Certificate. The Signed_Application_Form is a household document: one per Submission, naming every Party. The others are per-Party documents.
- **Signed_Application_Form**: The agency's rental application form, completed and signed.
- **Payslips**: The three most recent salary statements of a Party.
- **Identity_Document**: A copy of an identity card and/or residence permit.
- **Non_Prosecution_Certificate**: An "attestation de non-poursuites" issued less than three months before submission.
- **Document_Scanner**: The backend component that analyses submitted documents with Amazon Bedrock.
- **Income_Threshold**: The minimum monthly income, equal to 3 × (monthly rent + monthly charges) = 3 × (CHF 1950 + CHF 150) = CHF 6300.
- **Submission**: The Applicant's contact details, answers, and uploaded documents, stored as one record.
- **Submission_Id**: The unique, unguessable identifier of a Submission, used as the record key and as the name of its folder in the documents bucket.
- **Notification_Service**: The component sending emails to the Tenant.
- **Retention_Period**: The maximum time of 180 days that a Submission may be stored.
- **Language_Toggle**: A manual control switching the Showcase_Site between French and English.
- **Site_Domain**: The fully qualified hostname at which the Showcase_Site is reached, for example `apartment.example.ch`, configured by the Tenant.
- **Site_Certificate**: The public ACM certificate for the Site_Domain used by CloudFront, issued in us-east-1 as CloudFront requires.
- **Infrastructure_Stack**: The AWS CDK code that provisions and deploys the Showcase_Site and its backend.
- **Application_Short_Name**: The short unique identifier of this application used in resource names, `apt_rental` by default.
- **Resource_Name**: The name of an AWS resource, in the form `<type prefix>-<Application_Short_Name>-<purpose>`, for example `lam-apt_rental-scan-submission`.
- **Budget_Cap**: The maximum AWS spend for this application, USD 50 by default, configurable.
- **Kill_Switch**: The automatic mechanism that makes the application unusable when the Budget_Cap is reached.
- **Estimated_AI_Spend**: The cumulative cost of Amazon Bedrock calls estimated by the application from token usage and configured token prices.
- **AI_Spend_Cap**: The maximum Estimated_AI_Spend after which no more Bedrock calls are made, USD 20 by default, configurable.
- **Co_Applicant**: The second person of a couple applying together with the Applicant.
- **Party**: A person included in a Submission, either the Applicant or the Co_Applicant.
- **Combined_Income**: The sum of the monthly gross incomes of all Parties of a Submission. For a Submission with a single Party, it equals that Party's income.
- **Furniture_Item**: A piece of furniture the Tenant offers for sale, with an identifier, a name in French and English, and a price in CHF.
- **Furniture_Catalog**: The configured list of Furniture_Items. It contains placeholder items until the Tenant provides the final list.
- **Furniture_Section**: The optional section of the Interest_Form listing the Furniture_Catalog.
- **Furniture_Selection**: The set of Furniture_Items an Applicant checked in the Furniture_Section.
- **Furniture_Total**: The sum of the prices of the Furniture_Items in a Furniture_Selection, in CHF.

## Requirements

### Requirement 1: Apartment Showcase

**User Story:** As a Visitor, I want to see the key facts and photos of the apartment at a glance, so that I can quickly decide whether I am interested.

#### Acceptance Criteria

1. THE Showcase_Site SHALL display the monthly rent of CHF 1950, the monthly charges of CHF 150, the number of rooms (3), the surface (61 m²), the presence of a cellar, and the location near Plainpalais in Geneva.
2. THE Showcase_Site SHALL display a descriptive text of the apartment.
3. THE Showcase_Site SHALL display the apartment photos grouped by living room, kitchen, bathroom, hallway, and bedrooms.
4. WHEN a Visitor selects a photo, THE Showcase_Site SHALL display that photo in an enlarged view.
5. THE Showcase_Site SHALL display the Income_Threshold and the list of Required_Documents before the Visitor opens the Interest_Form.
6. THE Showcase_Site SHALL provide a visible call to action leading to the Interest_Form.
7. THE Showcase_Site SHALL render correctly on mobile and desktop viewport widths.
8. THE Showcase_Site SHALL serve the photos from the `photos` folder of the repository, in resized web-optimized versions.

### Requirement 2: Language Toggle

**User Story:** As a Visitor, I want to switch between French and English, so that I can read the site in my preferred language.

#### Acceptance Criteria

1. THE Showcase_Site SHALL provide a Language_Toggle offering French and English on every page.
2. WHEN a Visitor activates the Language_Toggle, THE Showcase_Site SHALL display all text, form labels, and validation messages in the selected language without losing entered form data.
3. THE Showcase_Site SHALL display French by default and SHALL NOT detect the Visitor's language automatically.
4. WHEN a Visitor has selected a language, THE Showcase_Site SHALL keep that language for the rest of the visit.

### Requirement 3: Dynamic Interest Form

**User Story:** As a Visitor, I want a form that tells me exactly what to provide, so that I submit a complete application the first time.

#### Acceptance Criteria

1. THE Interest_Form SHALL collect the Visitor's full name, email address, phone number, and desired move-in date. The move-in date SHALL be a choice among the dates configured in `moveInDates` (currently 15.02.2027 and 01.03.2027), shown in the selected language; the backend SHALL reject any other date.
1a. THE Interest_Form SHALL state, above the submit action, that an applicant whose application is selected will be contacted with a proposed date to visit the apartment.
2. THE Interest_Form SHALL collect the declared gross monthly income in CHF of each Party.
3. THE Interest_Form SHALL render one upload field per household Required_Document for the Submission, and one upload field per per-Party Required_Document for each Party, generated from a configuration list of Required_Documents.
4. THE Interest_Form SHALL display for each upload field its label, a short description, and the accepted file types.
5. WHEN the configuration list of Required_Documents changes, THE Interest_Form SHALL display the updated upload fields without code changes to the form component.
6. THE Interest_Form SHALL offer a download link to the Signed_Application_Form template, if the Tenant has provided the template file.
7. WHEN the Visitor has uploaded a file to a field, THE Interest_Form SHALL display the file name and offer a way to remove or replace it.
8. THE Interest_Form SHALL ask for no consent. It SHALL show, above the submit action and in the selected language, one short statement that the documents are stored in Switzerland, deleted automatically after the Retention_Period, and accessible only to the Tenant and the Agency. (Replaces the earlier consent checkboxes.)

### Requirement 4: Submission Validation

**User Story:** As the Tenant, I want incomplete applications blocked, so that the Agency only receives complete files.

#### Acceptance Criteria

1. WHILE a household Required_Document, or a per-Party Required_Document of any Party, has no uploaded file, THE Interest_Form SHALL keep the submit action disabled. Payslips follow criterion 9 instead.
2. WHILE any mandatory text field is empty or invalid, THE Interest_Form SHALL keep the submit action disabled.
3. (Removed: there is no consent to gate the submit action.)
4. THE Interest_Form SHALL indicate, at each missing or invalid field itself, the reason it blocks submission. There is no separate list of reasons.
5. WHEN a Submission request reaches the backend with any Required_Document missing for any Party, THE Showcase_Site SHALL reject the request with an error and SHALL NOT store a Submission.
6. IF an uploaded file is not a PDF, THEN THE Interest_Form SHALL reject the file and display the accepted type. The backend SHALL reject any other type, whatever the configuration lists, and the Document_Scanner SHALL never send a non-PDF object to Amazon Bedrock.
7. IF an uploaded file exceeds 10 MB, THEN THE Interest_Form SHALL reject the file and display the size limit.
8. WHEN a Party uploads Payslips, THE Interest_Form SHALL require exactly three files or a single file containing the three payslips for that Party.
9. THE Interest_Form SHALL require Payslips from every Party who declares an income above 0, and from at least one Party of the Submission. A Party who declares no income MAY upload no Payslips, so a couple uploads at most six payslips. The backend SHALL apply the same rule.

### Requirement 5: Submission Handling and Notification

**User Story:** As the Tenant, I want to receive every submission by email, so that I can forward the file to the Agency.

#### Acceptance Criteria

1. WHEN a Visitor submits a valid Interest_Form, THE Showcase_Site SHALL store the Submission and display a confirmation message in the selected language.
2. WHEN a Submission is stored, THE Notification_Service SHALL send an email to the Tenant containing the Applicant's details, the declared income, and secure time-limited links to the uploaded documents.
3. THE Notification_Service SHALL NOT attach the documents in plain form to the email.
4. IF sending the email fails, THEN THE Notification_Service SHALL retry and SHALL record the failure so that the Tenant can retrieve the Submission.
5. THE Showcase_Site SHALL throttle API requests with a global rate limit and burst limit to prevent abuse, as specified in Requirement 14.

### Requirement 6: AI Document Scanning

**User Story:** As the Tenant, I want documents scanned automatically, so that applicants who clearly cannot qualify are filtered out before I spend time on them.

#### Acceptance Criteria

1. WHEN a Submission is stored, THE Document_Scanner SHALL analyse the Required_Documents of every Party of that Submission using Amazon Bedrock.
2. THE Document_Scanner SHALL compute the monthly gross income of each Party as the average gross pay of that Party's individual payslips, with high confidence only when three payslips were read clearly. A Party who declared no income and uploaded no Payslips SHALL count as an income of 0 with high confidence.
3. THE Document_Scanner SHALL check that each uploaded document matches the type declared for its upload field.
3a. THE Document_Scanner SHALL read the name of the person each document is about, and the employee name and gross pay of each individual payslip. Code, not the model, SHALL compare those names with the declared names: the per-Party documents and Payslips with the name of the Party who uploaded them, and the Signed_Application_Form with the name of every Party.
3b. IF a name read clearly on a document shares no word with the name it must match, THEN THE Document_Scanner SHALL mark the Submission as rejected with the reason naming that document and its Party. A name that matches only in part (for example a shared surname or an initial), or that could not be read clearly, SHALL lead to "needs manual review".
3c. THE Document_Scanner SHALL NOT send the declared names to Amazon Bedrock and SHALL NOT store or log the names read on the documents; only the match verdict is stored.
4. THE Document_Scanner SHALL check that the Non_Prosecution_Certificate of each Party is dated less than three months before the Submission date.
5. THE Document_Scanner SHALL produce for each Submission a structured result containing, per Party, the extracted income, a per-document verdict, a confidence level, and a written reason.
6. IF the Combined_Income is below the Income_Threshold and the income extraction of every Party has high confidence, THEN THE Document_Scanner SHALL mark the Submission as rejected with the reason "income below threshold".
7. IF a document clearly does not match its declared type with high confidence, THEN THE Document_Scanner SHALL mark the Submission as rejected with the reason naming that document and its Party.
8. IF the Non_Prosecution_Certificate of a Party is older than three months with high confidence, THEN THE Document_Scanner SHALL mark the Submission as rejected with the reason "certificate too old" naming that Party.
9. IF the Non_Prosecution_Certificate of a Party shows prosecutions, THEN THE Document_Scanner SHALL mark the Submission as rejected with the reason "prosecutions recorded" naming that Party.
10. IF the Document_Scanner cannot reach a high-confidence verdict, THEN THE Document_Scanner SHALL mark the Submission as "needs manual review" and SHALL NOT reject it.
11. IF the Bedrock call fails or times out, THEN THE Document_Scanner SHALL mark the Submission as "needs manual review" and record the error.
12. THE Document_Scanner SHALL compare, for each Party, the income extracted from the Payslips with the declared income and SHALL flag a discrepancy greater than 10 percent in the result.

### Requirement 7: Rejection and Review Notifications

**User Story:** As the Tenant, I want to know why an applicant was rejected, so that I can verify the decision.

#### Acceptance Criteria

1. WHEN the Document_Scanner marks a Submission as rejected, THE Notification_Service SHALL send an email to the Tenant stating the name of each Party, the rejection reason, the extracted values including the Combined_Income, and the affected documents.
2. WHEN the Document_Scanner marks a Submission as "needs manual review", THE Notification_Service SHALL send an email to the Tenant stating the reason.
3. WHEN the Document_Scanner marks a Submission as passing all checks, THE Notification_Service SHALL send an email to the Tenant stating that the Submission is ready to forward to the Agency.
3a. BEFORE that email is sent, THE Document_Scanner SHALL merge every uploaded PDF of the Submission into a single PDF, in this order: the Signed_Application_Form, the Identity_Document(s), the Non_Prosecution_Certificate(s), then the Payslips (Applicant before Co_Applicant within each type), and SHALL store it in a bucket dedicated to positive Submissions, named `<Submission id>.pdf`.
3b. THE email of criterion 3 SHALL state the Submission id and the bucket and key of the single PDF, so the Tenant can download it from the AWS console.
3c. IF the single PDF cannot be built, THEN THE Document_Scanner SHALL mark the Submission as "needs manual review" with that reason instead of passing it.
3d. THE single PDF SHALL follow the retention and deletion rules of Requirement 8 like the uploaded documents.
4. THE Notification_Service SHALL NOT send any email to the Applicant or the Co_Applicant, whatever the outcome of the Submission. Only the Tenant is told of a decision.
5. THE Notification_Service SHALL write emails to the Tenant in the language selected by the Tenant in configuration.
6. WHEN a Submission is stored, THE Interest_Form SHALL show the Visitor a confirmation that the Submission was received, without stating the outcome, any next step, or any contact detail of the Tenant.

### Requirement 8: Privacy, Retention, and Swiss Data Residency

**User Story:** As the Tenant, I want applicants' personal data kept in Switzerland and deleted quickly, so that I comply with data-protection obligations.

#### Acceptance Criteria

1. THE Showcase_Site SHALL be deployed in the AWS Zurich region (eu-central-2) and SHALL store all Submissions and documents in that region.
2. THE Document_Scanner SHALL invoke Amazon Bedrock models using inference located in Switzerland where available.
3. WHERE no Swiss in-region inference is available for the selected model, THE Document_Scanner SHALL use only a cross-region inference profile limited to EU regions.
4. THE Document_Scanner SHALL NOT send document content to any region outside the EU.
5. THE Showcase_Site SHALL delete each Submission and its documents no later than the end of the Retention_Period of 180 days after the Submission date.
6. WHEN the Tenant requests deletion of a Submission, THE Showcase_Site SHALL delete that Submission and its documents.
7. THE Showcase_Site SHALL encrypt documents at rest and in transit and SHALL restrict access to stored documents to the Tenant.
8. (Removed: there is no separate privacy notice page; criterion 3.8 states the storage location, the Retention_Period and who has access.)
9. THE Showcase_Site SHALL NOT write document contents or extracted personal data to application logs.
10. WHEN a Submission is created, THE Showcase_Site SHALL generate a unique Submission_Id and SHALL use it as the key of the Submission record.
11. THE Showcase_Site SHALL store the uploaded files of a Submission only in a dedicated folder of the documents bucket named after its Submission_Id, and SHALL NOT store files of different Submissions in the same folder.
12. THE Showcase_Site SHALL store in the folder of a Submission only the uploaded Required_Documents of its Parties, named without the original file name.
13. WHEN a Submission is deleted, whether by request or at the end of the Retention_Period, THE Showcase_Site SHALL delete its record and all objects of its folder.

### Requirement 9: Configuration

**User Story:** As the Tenant, I want to change apartment facts and thresholds without touching the code logic, so that I can adapt the site if conditions change.

#### Acceptance Criteria

1. THE Showcase_Site SHALL read the rent, charges, rooms, surface, Required_Documents list, income multiplier (3), retention period, Site_Domain, and Tenant email address from a configuration file or environment settings.
2. THE Showcase_Site SHALL compute the Income_Threshold as the income multiplier × (rent + charges).
3. IF a required configuration value is missing at startup or deploy time, THEN THE Showcase_Site SHALL fail with an error naming the missing value.

### Requirement 10: Optional Furniture Purchase

**User Story:** As a Visitor, I want to indicate which of the Tenant's furniture I would buy and see the total price, so that I can take over the apartment already furnished.

#### Acceptance Criteria

1. THE Interest_Form SHALL include a Furniture_Section that is optional and is not required to submit the form.
2. THE Furniture_Section SHALL list every Furniture_Item of the Furniture_Catalog with its name in the selected language and its price in CHF.
3. THE Furniture_Section SHALL provide a checkbox for each Furniture_Item, unchecked by default.
4. WHEN an Applicant checks or unchecks a Furniture_Item, THE Interest_Form SHALL recompute and display the Furniture_Total immediately.
5. WHILE the Furniture_Selection is empty, THE Interest_Form SHALL display a Furniture_Total of CHF 0.
6. WHEN the Visitor activates the Language_Toggle, THE Interest_Form SHALL keep the Furniture_Selection unchanged.
7. THE Furniture_Catalog SHALL be read from configuration and SHALL contain at least three placeholder Furniture_Items until the Tenant replaces them.
8. WHEN a Submission contains a Furniture_Selection, THE Showcase_Site SHALL store the selected Furniture_Items with their prices at the time of submission and the Furniture_Total.
9. WHEN a Submission contains a Furniture_Selection, THE Notification_Service SHALL include in the email to the Tenant the name and price of each selected Furniture_Item and the Furniture_Total.
10. WHEN a Submission request reaches the backend, THE Showcase_Site SHALL recompute the Furniture_Total from the Furniture_Catalog and SHALL ignore any total or price sent by the client.
11. IF a Submission request references a Furniture_Item that is not in the Furniture_Catalog, THEN THE Showcase_Site SHALL reject the request with an error and SHALL NOT store a Submission.
12. THE Document_Scanner SHALL NOT use the Furniture_Selection when deciding whether to reject a Submission.

### Requirement 11: Couple Applications

**User Story:** As a couple, we want to apply together and have our incomes added up, so that our application is judged on our joint means.

#### Acceptance Criteria

1. THE Interest_Form SHALL offer a choice between applying alone and applying as a couple, with applying alone selected by default.
2. WHEN a Visitor selects applying as a couple, THE Interest_Form SHALL display for the Co_Applicant the fields full name, email address, phone number, declared gross monthly income, and one upload field per per-Party Required_Document. The household Signed_Application_Form stays a single field for the Submission.
3. WHEN a Visitor switches from applying as a couple to applying alone, THE Interest_Form SHALL remove the Co_Applicant fields and discard the Co_Applicant data and files.
4. WHILE the Visitor applies as a couple, THE Interest_Form SHALL keep the submit action disabled until the Co_Applicant has provided all mandatory fields and every per-Party Required_Document that applies (Payslips per Requirement 4 criterion 9).
5. WHEN a Submission request declares a couple and reaches the backend without the Co_Applicant details or any Co_Applicant Required_Document, THE Showcase_Site SHALL reject the request with an error and SHALL NOT store a Submission.
6. (Removed: the Interest_Form shows no income total. Only the Document_Scanner can check income, from the payslips; the Showcase_Site still shows the Income_Threshold.)
7. THE Document_Scanner SHALL compute the Combined_Income as the sum of the incomes extracted for all Parties.
8. IF the income of any Party cannot be extracted with high confidence, THEN THE Document_Scanner SHALL NOT reject the Submission for insufficient income and SHALL mark it as "needs manual review", unless the sum of the incomes extracted with high confidence already reaches the Income_Threshold.
9. WHEN a Submission is stored, THE Notification_Service SHALL include in the email to the Tenant the details, declared income, and document links of each Party.
10. (Removed: no confirmation about the Co_Applicant is asked.)
11. THE Showcase_Site SHALL apply the Retention_Period and the deletion requirements of Requirement 8 to the data and documents of every Party.

### Requirement 12: Custom Domain and HTTPS

**User Story:** As the Tenant, I want the site served at a hostname in one of my existing Route 53 hosted zones, so that visitors reach it at a clean address over HTTPS.

#### Acceptance Criteria

1. THE Showcase_Site SHALL be reachable over HTTPS at the Site_Domain through a CloudFront distribution.
2. THE Infrastructure_Stack SHALL request the Site_Certificate in us-east-1 with DNS validation and SHALL attach it to the CloudFront distribution.
3. THE Infrastructure_Stack SHALL keep every other resource, including all stores of personal data, in eu-central-2, and SHALL create in us-east-1 only the Site_Certificate.
4. WHEN a Visitor requests the Showcase_Site over HTTP, THE Showcase_Site SHALL redirect the request to HTTPS.
5. WHERE a hosted zone name is configured, THE Infrastructure_Stack SHALL create the certificate validation record and the alias records for the Site_Domain in that hosted zone.
6. WHERE no hosted zone name is configured, THE Infrastructure_Stack SHALL output the certificate validation record and the CloudFront domain name, so that the Tenant can create the DNS records manually.
7. IF the Site_Domain is missing from the configuration, THEN THE Infrastructure_Stack SHALL fail at synthesis with an error naming the Site_Domain.
8. THE Showcase_Site SHALL allow cross-origin API calls only from the origin of the Site_Domain.

### Requirement 13: Resource Naming Convention

**User Story:** As the Tenant, I want every AWS resource named with a type prefix and the application short name, so that I can recognize the resources of this application in a shared AWS account.

#### Acceptance Criteria

1. THE Infrastructure_Stack SHALL name every AWS resource it creates as a Resource_Name using the type prefix `cfn` for CloudFront distributions, `rol` for IAM roles, `pol` for IAM managed policies, `lam` for Lambda functions, `ddb` for DynamoDB tables, `api` for API Gateway APIs, `s3` for S3 buckets, `sqs` for SQS queues, `sns` for SNS topics, `bgt` for AWS budgets, `cwl` for CloudWatch log groups, and `stk` for CloudFormation stacks.
2. THE Infrastructure_Stack SHALL read the Application_Short_Name from the configuration and SHALL default it to `apt_rental`.
3. WHERE a resource type does not accept underscores in its name, THE Infrastructure_Stack SHALL replace each underscore of the Application_Short_Name by a hyphen in that Resource_Name.
4. WHERE a resource type has no name property, THE Infrastructure_Stack SHALL set the Resource_Name as the `Name` tag of the resource.
5. THE Infrastructure_Stack SHALL append the AWS account id and the region to S3 bucket Resource_Names so that the names are globally unique and lowercase.
6. IF a Resource_Name exceeds the maximum length of its resource type, THEN THE Infrastructure_Stack SHALL fail at synthesis with an error naming the resource.
7. THE Infrastructure_Stack SHALL tag every resource with `Application` set to the Application_Short_Name.

### Requirement 14: Cost Efficiency and Spending Guardrails

**User Story:** As the Tenant, I want the application to cost as little as possible and to stop working if spending reaches my limit, so that this personal project cannot generate a surprise bill.

#### Acceptance Criteria

1. THE Infrastructure_Stack SHALL use only pay-per-use services and SHALL NOT provision resources with a fixed recurring cost, including web application firewalls, NAT gateways, VPC endpoints, load balancers, customer-managed KMS keys, provisioned Lambda concurrency, and provisioned DynamoDB capacity.
2. THE Infrastructure_Stack SHALL run Lambda functions on arm64 with at most 512 MB of memory and a timeout of at most 10 seconds for API-facing functions and at most 90 seconds for the scanning function.
3. THE Infrastructure_Stack SHALL use the lowest CloudFront price class that covers Europe and SHALL set CloudWatch log retention to 14 days.
4. THE Infrastructure_Stack SHALL create an AWS budget of the Budget_Cap, filtered on the `Application` cost allocation tag of the Application_Short_Name.
5. WHEN the actual cost reaches 80 percent of the Budget_Cap, THE Infrastructure_Stack budget SHALL send an email warning to the Tenant.
6. WHEN the actual cost reaches 100 percent of the Budget_Cap, THE Kill_Switch SHALL set the reserved concurrency of every application Lambda function to 0, SHALL disable the CloudFront distribution, and SHALL send an email to the Tenant.
7. WHILE the Kill_Switch is active, THE Showcase_Site SHALL NOT accept Submissions and SHALL NOT run document scans.
8. WHEN the Tenant runs the documented reset command, THE Kill_Switch SHALL restore the reserved concurrency of the Lambda functions and SHALL re-enable the CloudFront distribution.
9. WHEN a scan completes, THE Document_Scanner SHALL add the cost computed from the Bedrock token usage and the configured token prices to the Estimated_AI_Spend.
10. IF the Estimated_AI_Spend has reached the AI_Spend_Cap, THEN THE Document_Scanner SHALL NOT call Amazon Bedrock and SHALL mark the Submission as "needs manual review" with the reason "AI budget reached".
11. THE Showcase_Site SHALL accept at most 50 MB of files per Submission.
12. THE Infrastructure_Stack SHALL throttle the API to at most 5 requests per second with a burst of 10, SHALL limit the scanning function to a reserved concurrency of 2, and SHALL move a scan message to the dead-letter queue after 3 failed receives.
13. THE Document_Scanner SHALL send at most a configured number of pages per document to Amazon Bedrock, 5 by default.
14. IF a request fails because the API is unavailable while the Kill_Switch is active, THEN THE Interest_Form SHALL display a message in the selected language explaining that applications are currently closed.
15. THE Showcase_Site SHALL read the Budget_Cap, AI_Spend_Cap, Bedrock token prices, and maximum pages per document from the configuration.
