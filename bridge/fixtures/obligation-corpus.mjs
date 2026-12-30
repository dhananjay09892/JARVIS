/**
 * Synthetic documents with a known next due date and amount, for the renewal
 * reading score shown in Diagnostics. Every name, number and date is made up.
 * `due: null` means the document asks for nothing; `amount: null` means no
 * figure belongs to the date.
 */
const d = (id, due, amount, ...lines) => ({ id, due, amount, text: lines.join('\n') })

export const OBLIGATION_CORPUS = [
  d('motor-policy', '2027-01-12', 12450, 'Shield General Insurance', 'Motor policy schedule', 'Premium: ₹12,450.00', 'Renewal date: 12/01/2027'),
  d('health-policy', '2027-02-03', 18900, 'CarePlus Health Insurance', 'Policy number HP-0000', 'Policy end date: 3 February 2027', 'Renewal premium: Rs. 18,900'),
  d('home-policy', '2027-03-21', 240, 'Northwind Insurance', 'Your home policy expires on 21 March 2027.', 'Annual premium £240.00'),
  d('passport', '2027-03-15', null, 'Passport', 'Name: A Person', 'Date of issue: 16 Mar 2017', 'Date of expiry', '15 Mar 2027'),
  d('visa', '2027-06-30', null, 'Visitor visa', 'Issued: 01/07/2026', 'Valid until 30/06/2027'),
  d('driving-licence', '2028-11-09', null, 'Driving Licence', 'Date of issue: 10 November 2008', 'Valid till 09-11-2028'),
  d('laptop-warranty', '2027-09-14', 64990, 'Orbit Electronics', 'Laptop invoice', 'Invoice date: 15/09/2026', 'Amount paid ₹64,990.00', 'Warranty valid till 14/09/2027'),
  d('fridge-warranty', '2028-04-05', null, 'Coolhouse Appliances', 'Warranty card', 'Purchased 6 April 2026', 'Warranty ends April 5, 2028'),
  d('puc', '2027-05-18', 80, 'City Emission Test Centre', 'Vehicle PUC certificate', 'Fee Rs 80.00', 'Valid upto: 18/05/2027'),
  d('mot', '2027-07-22', 54.85, 'Kerbside Garage', 'MOT certificate', 'Fee £54.85', 'Expiry date 22.07.2027'),
  d('electricity', '2027-01-08', 2314, 'State Power Board', 'Electricity bill', 'Bill date: 24/12/2026', 'Amount due: ₹2,314.00', 'Due date: 08/01/2027'),
  d('water', '2027-01-20', 41.3, 'Riverside Water', 'Water bill', 'Amount due $41.30', 'Please pay. Due by January 20, 2027'),
  d('broadband', '2027-01-05', 999, 'FibreNet', 'Broadband invoice', 'Total ₹999.00', 'Payment due: 5 Jan 2027'),
  d('card', '2027-01-17', 15320.5, 'Union Bank credit card statement', 'Statement date: 28/12/2026', 'Total amount due: INR 15,320.50', 'Minimum amount due: INR 770.00', 'Payment due date: 17/01/2027'),
  d('card-limit-first', '2027-01-25', 4210, 'Metro Card statement', 'Credit limit: ₹2,00,000', 'Due date: 25/01/2027', 'Amount due: ₹4,210.00'),
  d('streaming', '2027-01-11', 649, 'Streamflix', 'Your subscription', 'Next billing date: 2027-01-11', 'Monthly charge ₹649'),
  d('hosting', '2027-04-02', 89, 'Cloudy Hosting', 'Your plan renews on April 2, 2027', 'Amount: USD 89.00'),
  d('gym', '2027-02-28', 45, 'Stronger Gym', 'Membership renewal', 'Next payment 28 Feb 2027: €45.00'),
  d('domain', '2027-08-09', 14.99, 'Name Registry', 'Your domain expires 9 August 2027.', 'Renewal price: $14.99'),
  d('rent', '2027-01-01', 22000, 'Rent invoice', 'Amount: Rs. 22,000', 'Due date: 1st January 2027'),
  d('school-fee', '2027-01-15', 31500, 'Hillview School', 'Fee notice', 'Fee payable: ₹31,500', 'Last date to pay: 15/01/2027'),
  d('tax', '2027-03-31', 6200, 'Municipal Corporation', 'Property tax demand', 'Tax: ₹6,200', 'Pay before 31/03/2027'),
  d('grocery-receipt', null, null, 'Green Basket Supermarket', 'Date: 14/12/2026', 'Milk 120.00', 'Grand Total ₹557.02'),
  d('terms-letter', null, null, 'Dear customer,', 'Our terms changed on 1 December 2026.', 'No action is needed.'),
]
