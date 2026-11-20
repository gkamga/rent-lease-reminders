const APP_VERSION_ = '0.0.0-inc00';

/** Owner-only foundation page. Request parameters confer no authority. */
function doGet() {
  const health = getHealth();
  const template = HtmlService.createTemplateFromFile('ui/Index');
  template.health = health;
  return template.evaluate()
    .setTitle('Rent & Lease Reminder Manager')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** The only RPC endpoint. Never returns identity, project IDs, or properties. */
function getHealth() {
  const config = requireOwner_();
  return {
    status: 'OK',
    version: APP_VERSION_,
    environment: config.environment,
    dryRun: true,
    liveSendEnabled: false,
    emailEnabled: false,
    smsEnabled: false,
  };
}
