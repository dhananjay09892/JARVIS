/**
 * Synthetic receipts, invoices and emails with the date and total a reader
 * should find (plan 31: accuracy of amount and date). All invented; no real
 * shop, person or order. `total` or `date` of null means the document does not
 * state one, and reading anything there counts as wrong.
 */
const doc = (id, date, total, lines) => ({ id, date, total, text: lines.join('\n') })

export const RECEIPT_CORPUS = Object.freeze([
  doc('grocery-inr', '2026-03-14', 557.02, ['Green Basket Supermarket', 'GSTIN 24ABCDE1234F1Z5', 'Date: 14/03/2026', 'Milk 2L 120.00', 'Subtotal 530.50', 'GST 5% 26.52', 'Grand Total ₹557.02']),
  doc('cafe-usd', '2026-04-02', 9.75, ['Blue Lantern Cafe', '04/02/2026', 'Latte $4.50', 'Muffin $4.25', 'Tax $1.00', 'Total $9.75']),
  doc('hosting-email', '2026-02-01', 12.99, ['From: "Cloudy Hosting" <billing@cloudy.example>', 'Subject: Your receipt', 'Date: 2026-02-01', 'Amount due: $12.99']),
  doc('fuel', '2026-05-19', 2100, ['Highway Fuel Station', 'Receipt no 00451237', '19-05-2026 18:42', 'Petrol 20.5 L @ 102.44', 'Total Amount Rs. 2,100.00']),
  doc('laptop-lakh', '2026-01-08', 124990, ['Circuit House Electronics', 'Invoice date: 8 January 2026', 'Laptop 14in 1,05,924.00', 'IGST 18% 19,066.00', 'Grand Total: INR 1,24,990.00']),
  doc('pharmacy', '2026-06-30', 348.5, ['City Care Pharmacy', 'Bill Date 30.06.2026', 'Paracetamol 2 x 18.00', 'Net Payable 348.50']),
  doc('hotel', '2026-07-12', 268.4, ['Harbour View Hotel', 'Arrival July 10, 2026', 'Departure July 12, 2026', 'Invoice date: July 12, 2026', 'Total due EUR 268.40']),
  doc('uk-taxi', '2026-08-23', 18.6, ['Riverside Cabs', '23 Aug 2026', 'Fare £15.50', 'Tip £3.10', 'Total paid £18.60']),
  doc('restaurant-items', '2026-09-05', 1486, ['Spice Route Restaurant', 'Date 05/09/2026', 'Total Items 6', 'Sub Total 1415.00', 'CGST 35.38', 'SGST 35.37', 'Total 1486.00']),
  doc('total-next-line', '2026-03-03', 64.2, ['Corner Hardware', '2026-03-03', 'Screws 4.20', 'Paint 60.00', 'TOTAL', '64.20']),
  doc('savings-line', '2026-10-11', 41.35, ['FreshWay Mart', '11/10/2026', 'Total savings 6.00', 'Total 41.35']),
  doc('electricity', '2026-11-02', 1834, ['State Power Distribution', 'Electricity bill', 'Bill date: 02 Nov 2026', 'Due date: 20 Nov 2026', 'Amount due ₹1,834.00']),
  doc('broadband-email', '2026-11-05', 799, ['From: FibreLink <no-reply@fibrelink.example>', 'Subject: Invoice for November', 'Date: Thu, 5 Nov 2026 09:12:00 +0530', 'Total amount due: Rs 799']),
  doc('warranty', '2026-04-27', 32490, ['Home Appliance Depot', 'Tax Invoice', 'Order 402-5567812-9934', '27th April 2026', 'Washing machine 32,490.00', 'Grand total 32,490.00', 'Warranty 2 years']),
  doc('balance-due', '2026-02-18', 150, ['Maple Dental Clinic', 'Date of visit: 18 February 2026', 'Total charges $400.00', 'Insurance paid $250.00', 'Balance due $150.00']),
  doc('us-order', '2026-12-09', 57.98, ['ParcelPort', 'Order placed December 9, 2026', 'Items: $49.99', 'Shipping: $5.99', 'Tax: $2.00', 'Order total: $57.98']),
  doc('two-digit-year', '2026-03-21', 230, ['Lakeside Stationers', 'Date: 21/03/26', 'Total 230.00']),
  doc('euro-comma', '2026-06-14', 23.5, ['Bäckerei Sommer', '14.06.2026', 'Total 23,50 €']),
  doc('short-month-dash', '2026-07-07', 480, ['Metro Parking', '07-Jul-2026', 'Amount Paid: 480.00']),
  doc('round-total', '2026-05-01', 1200, ['Sunrise Gym', '1 May 2026', 'Monthly membership', 'Total: 1200']),
  doc('no-total', '2026-08-15', null, ['Family Trust Library', '15/08/2026', 'Books returned: 3', 'Thank you']),
  doc('no-date', null, 75, ['Kiosk 9', 'Water 25.00', 'Snacks 50.00', 'Total 75.00']),
  doc('gujarati', '2026-09-30', 310, ['શ્રી કિરાણા સ્ટોર', 'તારીખ 30/09/2026', 'કુલ / Total ₹310.00']),
  doc('card-footer', '2026-10-28', 89.9, ['Peak Outdoor', '28/10/2026', 'Jacket 89.90', 'TOTAL EUR 89.90', 'Card **** 4412', 'Auth 553201']),
])
